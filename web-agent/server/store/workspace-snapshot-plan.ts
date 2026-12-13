/**
 * server/store/workspace-snapshot-plan.ts —— 只读回滚计划。
 *
 * 语义：回滚到第 N 轮之前 = 恢复第 N 轮 start；若已经回滚过，则把基线轮也纳入范围，
 * 撤销 N 轮及之后的全部 agent 文件改动。任何用户漂移都整次拒绝。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { diffIndexes, indexWorkspace, type SnapshotEntry } from './snapshot-index';
import {
  emptyManifest,
  manifestFiles,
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
}

interface Range {
  items: RangeItem[];
  end: SnapshotManifest;
  complete: boolean;
  conflict?: 'missing-snapshot';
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
    items.push({ index: items.length, start, end });
    first ??= start;
    last = end;
  }
  return { items, end: last ?? emptyManifest(runId, to), complete };
}

function collectTouched(range: Range): Map<string, { before?: SnapshotEntry; after?: SnapshotEntry }> {
  const touched = new Map<string, { before?: SnapshotEntry; after?: SnapshotEntry }>();
  for (const item of range.items) {
    for (const change of diffIndexes(manifestFiles(item.start), manifestFiles(item.end))) {
      touched.set(change.path, { before: change.before ?? touched.get(change.path)?.before, after: change.after });
    }
  }
  return touched;
}

function collectChanges(
  layout: SnapshotLayout,
  workspace: string,
  start: SnapshotManifest,
  baselineFiles: Map<string, SnapshotEntry>,
  current: Map<string, SnapshotEntry>,
  touched: Map<string, { before?: SnapshotEntry; after?: SnapshotEntry }>,
): { changes: RewindChange[]; conflicts: RewindConflict[] } {
  const startFiles = manifestFiles(start);
  const changes: RewindChange[] = [];
  const conflicts: RewindConflict[] = [];
  for (const path of [...touched.keys()].sort()) {
    if (layout.hasUnsafePath(workspace, path)) {
      conflicts.push({ path, reason: 'path-unsafe' });
      continue;
    }
    const expected = baselineFiles.get(path);
    const actual = current.get(path);
    if (expected?.hash !== actual?.hash || !!expected !== !!actual) {
      conflicts.push({ path, reason: 'manual-change' });
      continue;
    }
    const desired = startFiles.get(path);
    if (!desired && !actual) continue;
    if (desired && actual?.hash === desired.hash) continue;
    changes.push({ path, action: desired ? 'restore' : 'delete', before: desired });
  }
  return { changes, conflicts };
}

function collectDrift(range: Range, touched: Map<string, unknown>): RewindConflict[] {
  const conflicts: RewindConflict[] = [];
  for (const [index, item] of range.items.entries()) {
    const drift = index === 0 ? undefined : range.items[index - 1]?.end;
    if (!drift) continue;
    for (const change of diffIndexes(manifestFiles(drift), manifestFiles(item.start))) {
      if (touched.has(change.path)) conflicts.push({ path: change.path, reason: 'manual-drift' });
    }
  }
  return conflicts;
}

/** 生成只读回滚计划；调用方负责在 apply 前再次 plan。 */
export function buildRewindPlan(layout: SnapshotLayout, runId: string, turn: number, workspace: string): RewindPlan {
  const meta = layout.meta(runId);
  const start = layout.readManifest(join(layout.turnDir(runId, turn), 'start.json'), 'start');
  if (meta?.disabled || !start) return failure(runId, turn, turn, 'missing-snapshot');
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
  const current = indexWorkspace(workspace, layout.indexOptions);
  if (current.truncated) return failure(runId, turn, rangeEnd, 'missing-snapshot');
  const touched = collectTouched(range);
  const baselineManifest = baseline ? layout.readManifest(join(layout.turnDir(runId, baseline.turn), 'start.json'), 'start') : range.end;
  const { changes, conflicts } = collectChanges(layout, workspace, start, manifestFiles(baselineManifest), current.files, touched);
  const skipped = [...start.skipped, ...range.items.flatMap((item) => [...item.start.skipped, ...item.end.skipped])];
  return {
    runId,
    turn,
    baselineTurn: rangeEnd,
    changes,
    conflicts: [...new Map([...conflicts, ...collectDrift(range, touched)].map((item) => [`${item.path}:${item.reason}`, item])).values()],
    skipped: [...new Map(skipped.map((item) => [item.path, item])).values()],
    complete: range.complete,
  };
}
