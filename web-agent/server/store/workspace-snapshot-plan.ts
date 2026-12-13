/**
 * server/store/workspace-snapshot-plan.ts —— 只读回滚计划。
 *
 * 语义：回滚到第 N 轮之前 = 恢复第 N 轮 start；若已经回滚过，则把基线轮也纳入范围，
 * 撤销 N 轮及之后的全部 agent 文件改动。任何用户漂移都整次拒绝。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diffIndexes, indexWorkspace, type SnapshotEntry, type SnapshotIndex } from './snapshot-index';
import { mergeSnapshotText, type MergeLimiter } from './workspace-snapshot-merge';
import { resolveInSandbox } from '../../kernel/sandbox';
import {
  emptyManifest,
  manifestFiles,
  snapshotFile,
  type RewindChange,
  type RewindConflict,
  type RewindPlan,
  type SnapshotLayout,
  type SnapshotManifest,
} from './workspace-snapshot-types';

interface RangeItem {
  index: number;
  start: SnapshotManifest;
  end: SnapshotManifest;
  startFiles: Map<string, SnapshotEntry>;
  endFiles: Map<string, SnapshotEntry>;
}

interface Range {
  items: RangeItem[];
  end: SnapshotManifest;
  complete: boolean;
  conflict?: 'missing-snapshot';
}

/** Windows 文件系统不区分大小写；计划按同一键合并 Foo.txt/foo.txt。 */
const CASE_INSENSITIVE = process.platform === 'win32';

function pathKey(path: string): string {
  return CASE_INSENSITIVE ? path.replace(/\\/g, '/').toLowerCase() : path;
}

function entriesByKey(entries: ReadonlyMap<string, SnapshotEntry>): Map<string, SnapshotEntry> {
  const map = new Map<string, SnapshotEntry>();
  for (const entry of entries.values()) map.set(pathKey(entry.path), entry);
  return map;
}

interface MergeContext {
  runId: string;
  baseline: SnapshotManifest;
  startFiles: ReadonlyMap<string, { turn: number; path: string }>;
}

export type MergeSink = (change: RewindChange, data: Buffer) => void;

/** end 侧内容优先取 blob；文件在最后一轮未变化时回退到最近的 start 镜像。 */
function baseContent(
  layout: SnapshotLayout,
  context: MergeContext,
  entry: SnapshotEntry,
): { data: Buffer; turn?: number; path: string } | undefined {
  const blob = layout.readBlob(context.runId, entry.hash);
  if (blob) return { data: blob, path: entry.path };
  const candidate = context.startFiles.get(`${pathKey(entry.path)}\0${entry.hash}`);
  if (!candidate) return undefined;
  try {
    return {
      data: readFileSync(snapshotFile(layout.turnDir(context.runId, candidate.turn), candidate.path)),
      turn: candidate.turn,
      path: candidate.path,
    };
  } catch {
    return undefined;
  }
}

function failure(runId: string, turn: number, baselineTurn: number, reason: RewindConflict['reason']): RewindPlan {
  return { runId, turn, baselineTurn, changes: [], conflicts: [{ path: '*', reason }], skipped: [], complete: false };
}

function rangeManifests(layout: SnapshotLayout, runId: string, from: number, to: number): Range {
  const items: RangeItem[] = [];
  let last: SnapshotManifest | undefined;
  let first: SnapshotManifest | undefined;
  let complete = true;
  for (let turn = from; turn <= to; turn++) {
    const dir = layout.turnDir(runId, turn);
    const start = layout.readManifest(join(dir, 'start.json'), 'start');
    const end = layout.readManifest(join(dir, 'end.json'), 'end');
    if (!start || !end) return { items, end: last ?? first ?? emptyManifest(runId, turn), complete: false, conflict: 'missing-snapshot' };
    if (!start.complete || !end.complete) complete = false;
    items.push({ index: items.length, start, end, startFiles: manifestFiles(start), endFiles: manifestFiles(end) });
    first ??= start;
    last = end;
  }
  return { items, end: last ?? emptyManifest(runId, to), complete };
}

function collectTouched(range: Range): Map<string, { path: string; before?: SnapshotEntry; after?: SnapshotEntry }> {
  const touched = new Map<string, { path: string; before?: SnapshotEntry; after?: SnapshotEntry }>();
  for (const item of range.items) {
    for (const change of diffIndexes(item.startFiles, item.endFiles)) {
      const key = pathKey(change.path);
      const prior = touched.get(key);
      touched.set(key, {
        path: change.after?.path ?? change.before?.path ?? change.path,
        before: change.before ?? prior?.before,
        after: change.after ?? prior?.after,
      });
    }
  }
  return touched;
}

function mergedChange(
  desired: SnapshotEntry,
  expected: SnapshotEntry,
  actual: SnapshotEntry,
  base: { data: Buffer; turn?: number; path: string },
): RewindChange {
  return {
    path: desired.path,
    action: 'restore',
    before: desired,
    mode: 'merge',
    currentHash: actual.hash,
    baseHash: expected.hash,
    ...(base.turn === undefined ? {} : { baseTurn: base.turn }),
    basePath: base.path,
  };
}

async function tryMerge(
  layout: SnapshotLayout,
  workspace: string,
  turn: number,
  desired: SnapshotEntry | undefined,
  expected: SnapshotEntry,
  actual: SnapshotEntry,
  context: MergeContext,
  sink?: MergeSink,
): Promise<RewindChange | RewindConflict> {
  if (!desired) return { path: actual.path, reason: 'manual-change' };
  if (context.baseline.phase !== 'end') return { path: desired.path, reason: 'merge-unavailable' };
  const base = baseContent(layout, context, expected);
  if (!base) return { path: desired.path, reason: 'merge-unavailable' };
  let merged: Buffer | undefined;
  try {
    const desiredData = readFileSync(snapshotFile(layout.turnDir(context.runId, turn), desired.path));
    const currentData = readFileSync(resolveInSandbox(workspace, actual.path));
    merged = await mergeSnapshotText(desiredData, base.data, currentData);
  } catch {
    return { path: desired.path, reason: 'merge-unavailable' };
  }
  if (!merged) return { path: desired.path, reason: 'merge-conflict' };
  const change = mergedChange(desired, expected, actual, base);
  sink?.(change, merged);
  return change;
}

function candidatePath(
  desired: SnapshotEntry | undefined,
  actual: SnapshotEntry | undefined,
  touchedPath: string | undefined,
  key: string,
): string {
  return desired?.path ?? actual?.path ?? touchedPath ?? key;
}

function editedPair(expected: SnapshotEntry | undefined, actual: SnapshotEntry | undefined): [SnapshotEntry, SnapshotEntry] | undefined {
  if (!expected || !actual || expected.hash === actual.hash) return undefined;
  return [expected, actual];
}

function unchangedAtSamePath(desired: SnapshotEntry | undefined, actual: SnapshotEntry | undefined): boolean {
  return !!desired && !!actual && actual.hash === desired.hash && actual.path === desired.path;
}

interface MergeCandidate {
  desired: SnapshotEntry | undefined;
  expected: SnapshotEntry;
  actual: SnapshotEntry;
}

type ChangeSlot =
  | { kind: 'change'; change: RewindChange }
  | { kind: 'conflict'; conflict: RewindConflict }
  | { kind: 'merge'; candidate: MergeCandidate };

async function collectChanges(
  layout: SnapshotLayout,
  limiter: MergeLimiter,
  workspace: string,
  turn: number,
  start: SnapshotManifest,
  baselineFiles: Map<string, SnapshotEntry>,
  current: Map<string, SnapshotEntry>,
  touched: Map<string, { path: string; before?: SnapshotEntry; after?: SnapshotEntry }>,
  mergeContext: MergeContext,
  sink?: MergeSink,
): Promise<{ changes: RewindChange[]; conflicts: RewindConflict[] }> {
  const slots = buildChangeSlots(layout, workspace, start, baselineFiles, current, touched);
  const resolved = await Promise.all(
    slots.map(async (slot): Promise<ChangeSlot> => {
      if (slot.kind !== 'merge') return slot;
      const merged = await limiter.run(() =>
        tryMerge(layout, workspace, turn, slot.candidate.desired, slot.candidate.expected, slot.candidate.actual, mergeContext, sink),
      );
      return 'reason' in merged ? { kind: 'conflict', conflict: merged } : { kind: 'change', change: merged };
    }),
  );
  const changes: RewindChange[] = [];
  const conflicts: RewindConflict[] = [];
  for (const slot of resolved) {
    if (slot.kind === 'change') changes.push(slot.change);
    else if (slot.kind === 'conflict') conflicts.push(slot.conflict);
  }
  return { changes, conflicts };
}

function buildChangeSlots(
  layout: SnapshotLayout,
  workspace: string,
  start: SnapshotManifest,
  baselineFiles: Map<string, SnapshotEntry>,
  current: Map<string, SnapshotEntry>,
  touched: Map<string, { path: string; before?: SnapshotEntry; after?: SnapshotEntry }>,
): ChangeSlot[] {
  const startFiles = entriesByKey(manifestFiles(start));
  const baseline = entriesByKey(baselineFiles);
  const actualFiles = entriesByKey(current);
  const slots: ChangeSlot[] = [];
  for (const key of [...touched.keys()].sort()) {
    const desired = startFiles.get(key);
    const expected = baseline.get(key);
    const actual = actualFiles.get(key);
    const path = candidatePath(desired, actual, touched.get(key)?.path, key);
    if (layout.hasUnsafePath(workspace, path)) {
      slots.push({ kind: 'conflict', conflict: { path, reason: 'path-unsafe' } });
      continue;
    }
    if (!!expected !== !!actual) {
      slots.push({ kind: 'conflict', conflict: { path, reason: 'manual-change' } });
      continue;
    }
    const edited = editedPair(expected, actual);
    if (edited) {
      slots.push({ kind: 'merge', candidate: { desired, expected: edited[0], actual: edited[1] } });
      continue;
    }
    if (!desired && !actual) continue;
    // 大小写重命名在 Windows 上是同一个文件；哈希相同也要把原始大小写恢复回来。
    if (unchangedAtSamePath(desired, actual)) continue;
    slots.push({
      kind: 'change',
      change: {
        path: desired?.path ?? actual?.path ?? path,
        action: desired ? 'restore' : 'delete',
        before: desired,
        mode: 'replace',
        ...(actual ? { currentHash: actual.hash } : {}),
      },
    });
  }
  return slots;
}

function collectDrift(range: Range, touched: Set<string>): RewindConflict[] {
  const conflicts: RewindConflict[] = [];
  for (const [index, item] of range.items.entries()) {
    const drift = index === 0 ? undefined : range.items[index - 1];
    if (!drift) continue;
    for (const change of diffIndexes(drift.endFiles, item.startFiles)) {
      if (touched.has(pathKey(change.path))) conflicts.push({ path: change.path, reason: 'manual-drift' });
    }
  }
  return conflicts;
}

interface PreparedRange {
  range: Range;
  rangeEnd: number;
  baseline: { turn: number } | undefined;
}

function prepareRange(layout: SnapshotLayout, runId: string, turn: number): PreparedRange | RewindPlan {
  const baseline = layout.rewindBaseline(runId, turn);
  const turns = layout.turnNumbers(runId).sort((a, b) => a - b);
  const latestTurn = turns.at(-1);
  const lastTurn = turns
    .filter((value) => existsSync(join(layout.runDir(runId), `turn-${String(value).padStart(4, '0')}`, 'end.json')))
    .at(-1);
  if (latestTurn !== undefined && latestTurn > (lastTurn ?? -1) && latestTurn >= turn)
    return failure(runId, turn, turn, 'missing-snapshot');
  const rangeEnd = baseline ? baseline.turn - 1 : lastTurn;
  if (rangeEnd === undefined || rangeEnd < turn)
    return { ...failure(runId, turn, baseline?.turn ?? turn, 'missing-snapshot'), complete: true, conflicts: [] };
  const range = rangeManifests(layout, runId, turn, rangeEnd);
  if (range.conflict) return failure(runId, turn, rangeEnd, range.conflict);
  return { range, rangeEnd, baseline };
}

function startLookup(range: Range): Map<string, { turn: number; path: string }> {
  const lookup = new Map<string, { turn: number; path: string }>();
  for (const item of range.items) {
    for (const entry of item.startFiles.values()) {
      const key = `${pathKey(entry.path)}\0${entry.hash}`;
      if (!lookup.has(key)) lookup.set(key, { turn: item.start.turn, path: entry.path });
    }
  }
  return lookup;
}

/** 生成只读回滚计划；调用方负责在 apply 前再次 plan。 */
export async function buildRewindPlan(
  layout: SnapshotLayout,
  limiter: MergeLimiter,
  runId: string,
  turn: number,
  workspace: string,
  currentInput?: SnapshotIndex,
  mergeSink?: MergeSink,
): Promise<RewindPlan> {
  const meta = layout.meta(runId);
  const start = layout.readManifest(join(layout.turnDir(runId, turn), 'start.json'), 'start');
  if (meta?.disabled || !start) return failure(runId, turn, turn, 'missing-snapshot');
  const prepared = prepareRange(layout, runId, turn);
  if (!('range' in prepared)) return prepared;
  const { range, rangeEnd, baseline } = prepared;
  const current = currentInput ?? indexWorkspace(workspace, layout.indexOptions);
  if (current.truncated) return failure(runId, turn, rangeEnd, 'missing-snapshot');
  const touched = collectTouched(range);
  const baselineManifest = baseline ? layout.readManifest(join(layout.turnDir(runId, baseline.turn), 'start.json'), 'start') : range.end;
  if (!baselineManifest) return failure(runId, turn, rangeEnd, 'missing-snapshot');
  const { changes, conflicts } = await collectChanges(
    layout,
    limiter,
    workspace,
    turn,
    start,
    manifestFiles(baselineManifest),
    current.files,
    touched,
    {
      runId,
      baseline: baselineManifest,
      startFiles: startLookup(range),
    },
    mergeSink,
  );
  const skipped = [...start.skipped, ...range.items.flatMap((item) => [...item.start.skipped, ...item.end.skipped])];
  return {
    runId,
    turn,
    baselineTurn: rangeEnd,
    changes,
    conflicts: [
      ...new Map(
        [...conflicts, ...collectDrift(range, new Set(touched.keys()))].map((item) => [`${item.path}:${item.reason}`, item]),
      ).values(),
    ],
    skipped: [...new Map(skipped.map((item) => [item.path, item])).values()],
    complete: range.complete,
  };
}
