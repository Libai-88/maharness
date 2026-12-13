/**
 * server/store/workspace-snapshots.ts —— 按轮工作区快照与文件回滚。
 *
 * 目录布局（root = data/workspace-snapshots）：
 *   <runId>/run.json                 # 该 run 的快照预算/禁用原因
 *   <runId>/turn-0001/start/         # 轮次开始前的镜像（只链接旧快照，不链接当前文件）
 *   <runId>/turn-0001/start.json     # 索引
 *   <runId>/turn-0001/end.json       # 轮次结束后的索引
 *   <runId>/rewind.json              # 最近一次成功回滚的基线
 *
 * 不在数据库建表：快照是运行明细，随 run 目录清理；回滚前用 end 索引校验当前文件，
 * 检测到用户改动时整次拒绝，绝不静默覆盖。
 */
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { resolveInSandbox } from '../../kernel/sandbox';
import { diffIndexes, indexWorkspace, type SnapshotEntry, type SnapshotIndex } from './snapshot-index';
import { buildRewindPlan, type MergeSink } from './workspace-snapshot-plan';
import { MergeLimiter, mergeSnapshotText } from './workspace-snapshot-merge';
import { MergeBufferCache, RewindPlanCache, rewindPlanKey, snapshotFingerprint } from './workspace-snapshot-cache';
import { pruneOldRuns, pruneSnapshotTurns } from './workspace-snapshot-prune';
import { stageChanges } from './workspace-snapshot-stage';
import type { StagedChange } from './workspace-snapshot-model';
import {
  manifestFiles,
  readJson,
  SCHEMA_VERSION,
  SnapshotConflictError,
  SnapshotLayout,
  snapshotFile,
  writeJson,
  type RewindChange,
  type RewindPlan,
  type RewindResult,
  type SnapshotManifest,
  type SnapshotTurn,
  type SnapshotTurnList,
  type WorkspaceSnapshotOptions,
} from './workspace-snapshot-types';

export { SnapshotConflictError, type RewindPlan } from './workspace-snapshot-types';

function hashBytes(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 计划观察到的当前状态是否仍成立；undefined 表示计划时该路径不存在。 */
export function changeStillCurrent(change: RewindChange, current: Buffer | undefined): boolean {
  if (change.currentHash === undefined) return current === undefined;
  return current !== undefined && hashBytes(current) === change.currentHash;
}

/** 工作区快照管理器：同步文件操作，按 run 串行，避免并发快照互相穿插。 */
export class WorkspaceSnapshots {
  private readonly layout: SnapshotLayout;
  private readonly mergeLimiter: MergeLimiter;
  private readonly planCache = new RewindPlanCache();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(options: WorkspaceSnapshotOptions) {
    this.layout = new SnapshotLayout(options);
    this.mergeLimiter = new MergeLimiter(this.layout.config.maxMergeConcurrency);
  }

  private lock<T>(runId: string, task: () => T | Promise<T>): Promise<T> {
    const prior = this.locks.get(runId) ?? Promise.resolve();
    const next = prior.then(() => task());
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(runId, tail);
    void tail.finally(() => {
      if (this.locks.get(runId) === tail) this.locks.delete(runId);
    });
    return next;
  }

  /** 轮次第一次写工具前调用；重复调用幂等。临时失败只记 lastError，下一轮重试。 */
  beginTurn(runId: string, turn: number, workspace: string): Promise<void> {
    return this.lock(runId, () => {
      this.planCache.clearRun(runId);
      try {
        this.beginTurnSync(runId, turn, workspace);
      } catch (error) {
        try {
          const dir = this.layout.turnDir(runId, turn);
          if (!existsSync(join(dir, 'start.json'))) rmSync(dir, { recursive: true, force: true });
        } catch {
          /* 清理失败不覆盖原始错误 */
        }
        this.layout.recordError(runId, workspace, error);
      }
    });
  }

  private beginTurnSync(runId: string, turn: number, workspace: string): void {
    const dir = this.layout.turnDir(runId, turn);
    if (existsSync(join(dir, 'start.json'))) return;
    const rewind = readJson<{ turn?: number }>(join(this.layout.runDir(runId), 'rewind.json'));
    if (typeof rewind?.turn === 'number' && turn > rewind.turn) rmSync(join(this.layout.runDir(runId), 'rewind.json'), { force: true });
    const previous = this.layout.meta(runId);
    if (previous?.disabled) return;
    const index = indexWorkspace(workspace, this.layout.indexOptions);
    if (index.truncated) {
      this.layout.disable(
        runId,
        workspace,
        `工作区超过快照上限（${this.layout.config.maxFiles} 文件 / ${this.layout.config.maxRunBytes} 字节）`,
      );
      return;
    }
    mkdirSync(join(dir, 'start'), { recursive: true });
    const prior = this.layout.priorStart(runId, turn);
    const priorManifest = prior ? this.layout.readManifest(prior.manifest, 'start') : undefined;
    const priorFiles = manifestFiles(priorManifest);
    let bytes = 0;
    const files: SnapshotEntry[] = [];
    for (const entry of index.files.values()) {
      const target = join(dir, 'start', ...entry.path.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      const old = priorFiles.get(entry.path);
      const oldFile = prior && old?.hash === entry.hash ? snapshotFile(prior.dir, entry.path) : undefined;
      if (oldFile && existsSync(oldFile)) {
        try {
          linkSync(oldFile, target);
        } catch {
          copyFileSync(resolveInSandbox(workspace, entry.path), target);
        }
      } else {
        copyFileSync(resolveInSandbox(workspace, entry.path), target);
      }
      files.push(entry);
      bytes += entry.size;
      if (bytes > this.layout.config.maxRunBytes) {
        rmSync(dir, { recursive: true, force: true });
        this.layout.disable(runId, workspace, `工作区快照超过 ${this.layout.config.maxRunBytes} 字节`);
        return;
      }
    }
    const manifest: SnapshotManifest = {
      schemaVersion: SCHEMA_VERSION,
      runId,
      turn,
      phase: 'start',
      createdAt: Date.now(),
      workspace,
      complete: true,
      files,
      skipped: index.skipped,
    };
    writeJson(join(dir, 'start.json'), manifest);
    this.layout.saveMeta(runId, { schemaVersion: SCHEMA_VERSION, workspace, files: index.files.size, bytes });
    pruneSnapshotTurns(this.layout, runId, turn);
    this.layout.gcBlobs(runId);
  }

  /** checkpoint 落盘前调用；没有 start 或已经写过 end 时幂等。 */
  endTurn(runId: string, turn: number, workspace: string): Promise<void> {
    return this.lock(runId, () => {
      try {
        this.endTurnSync(runId, turn, workspace);
        this.layout.clearError(runId, workspace);
      } catch (error) {
        this.layout.recordError(runId, workspace, error);
      }
    });
  }

  private endTurnSync(runId: string, turn: number, workspace: string): void {
    const dir = this.layout.turnDir(runId, turn);
    if (!existsSync(join(dir, 'start.json')) || existsSync(join(dir, 'end.json'))) return;
    const index = indexWorkspace(workspace, this.layout.indexOptions);
    const start = this.layout.readManifest(join(dir, 'start.json'), 'start');
    if (start) this.storeChangedBlobs(runId, start, index.files, workspace);
    const manifest: SnapshotManifest = {
      schemaVersion: SCHEMA_VERSION,
      runId,
      turn,
      phase: 'end',
      createdAt: Date.now(),
      workspace,
      complete: !index.truncated,
      files: [...index.files.values()],
      skipped: index.skipped,
    };
    writeJson(join(dir, 'end.json'), manifest);
  }

  /** 只保存本轮变化的文件内容；行级合并需要 end 侧基线，未变化文件可由相邻 start 提供。 */
  private storeChangedBlobs(runId: string, start: SnapshotManifest, current: Map<string, SnapshotEntry>, workspace: string): void {
    let budget = this.layout.config.maxBlobBytes - this.layout.blobBytes(runId);
    for (const change of diffIndexes(manifestFiles(start), current)) {
      if (!change.after || budget <= 0) continue;
      try {
        const data = readFileSync(resolveInSandbox(workspace, change.after.path));
        if (hashBytes(data) !== change.after.hash) continue;
        budget -= this.layout.writeBlob(runId, change.after.hash, data, budget);
      } catch {
        /* 单个文件读失败只降低可合并性，不阻断 checkpoint */
      }
    }
  }

  /** 读取回滚预览；不写任何文件。 */
  plan(runId: string, turn: number, workspace: string): Promise<RewindPlan> {
    return this.lock(runId, async () => {
      const current = indexWorkspace(workspace, this.layout.indexOptions);
      const merged = new MergeBufferCache();
      const plan = await this.planSync(runId, turn, workspace, current, (change, data) => merged.remember(change, data));
      this.planCache.set(rewindPlanKey(runId, turn, workspace), plan, snapshotFingerprint(current), merged);
      return plan;
    });
  }

  private planSync(runId: string, turn: number, workspace: string, current?: SnapshotIndex, sink?: MergeSink): Promise<RewindPlan> {
    return buildRewindPlan(this.layout, this.mergeLimiter, runId, turn, workspace, current, sink);
  }

  /** 执行回滚；先预检全部路径，再并发 staging，最后串行原子替换。 */
  apply(runId: string, turn: number, workspace: string): Promise<RewindResult> {
    return this.lock(runId, () => this.applySync(runId, turn, workspace));
  }

  private async applySync(runId: string, turn: number, workspace: string): Promise<RewindResult> {
    const current = indexWorkspace(workspace, this.layout.indexOptions);
    const cached = this.layout.meta(runId)?.disabled
      ? undefined
      : this.planCache.take(rewindPlanKey(runId, turn, workspace), snapshotFingerprint(current));
    const merged = cached?.merged ?? new MergeBufferCache();
    const plan = cached
      ? cached.plan
      : await this.planSync(runId, turn, workspace, current, (change, data) => merged.remember(change, data));
    if (plan.conflicts.length || !plan.complete) throw new SnapshotConflictError(plan);
    const staged = await stageChanges(plan.changes, this.mergeLimiter, (change) =>
      this.stageChange(runId, turn, workspace, change, plan, merged),
    );
    const applied: StagedChange[] = [];
    try {
      for (const item of staged) this.commitChange(item, applied, plan);
    } catch (error) {
      this.rollbackChanges(applied, staged);
      throw error;
    }
    const restored = plan.changes.filter((item) => item.action === 'restore').length;
    const deleted = plan.changes.filter((item) => item.action === 'delete').length;
    const mergedCount = plan.changes.filter((item) => item.mode === 'merge').length;
    writeJson(join(this.layout.runDir(runId), 'rewind.json'), { turn, at: Date.now(), restored, deleted, merged: mergedCount });
    return { ...plan, restored, deleted, merged: mergedCount };
  }

  private async stageChange(
    runId: string,
    turn: number,
    workspace: string,
    change: RewindChange,
    plan: RewindPlan,
    merged: MergeBufferCache,
  ): Promise<StagedChange> {
    const checked = resolveInSandbox(workspace, change.path);
    // resolveInSandbox 会返回磁盘上的真实大小写；restore 必须保留 start 计划里的原始大小写。
    const target = change.action === 'restore' ? resolve(workspace, ...change.path.split('/')) : checked;
    if (existsSync(target) && !statSync(target).isFile())
      throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'not-a-file' }] });
    const current = existsSync(target) ? readFileSync(target) : undefined;
    if (!changeStillCurrent(change, current)) {
      throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'manual-drift' }] });
    }
    const temp = `${target}.${randomUUID()}.rewind.tmp`;
    try {
      if (change.action === 'restore') {
        mkdirSync(dirname(target), { recursive: true });
        if (change.mode === 'merge') {
          if (!current) throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'manual-drift' }] });
          await this.stageMerge(runId, turn, change, plan, current, temp, merged);
        } else writeFileSync(temp, readFileSync(snapshotFile(this.layout.turnDir(runId, turn), change.path)));
      }
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    return { change, target, temp, backup: current };
  }

  private async stageMerge(
    runId: string,
    turn: number,
    change: RewindChange,
    plan: RewindPlan,
    current: Buffer,
    temp: string,
    mergeCache: MergeBufferCache,
  ): Promise<void> {
    if (!change.baseHash) {
      throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'merge-unavailable' }] });
    }
    const cached = mergeCache.get(change);
    if (cached) {
      writeFileSync(temp, cached);
      return;
    }
    let base: Buffer | undefined;
    if (change.baseTurn !== undefined && change.basePath) {
      try {
        base = readFileSync(snapshotFile(this.layout.turnDir(runId, change.baseTurn), change.basePath));
      } catch {
        base = undefined;
      }
    } else {
      base = this.layout.readBlob(runId, change.baseHash);
    }
    if (!base) throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'merge-unavailable' }] });
    const desired = readFileSync(snapshotFile(this.layout.turnDir(runId, turn), change.path));
    const merged = await mergeSnapshotText(desired, base, current);
    if (!merged) throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'merge-conflict' }] });
    writeFileSync(temp, merged);
  }

  private commitChange(item: StagedChange, applied: StagedChange[], plan: RewindPlan): void {
    const current = existsSync(item.target) ? readFileSync(item.target) : undefined;
    if (!changeStillCurrent(item.change, current)) {
      throw new SnapshotConflictError({ ...plan, conflicts: [{ path: item.change.path, reason: 'manual-drift' }] });
    }
    if (item.change.action === 'restore') {
      rmSync(item.target, { force: true });
      renameSync(item.temp, item.target);
    } else if (current) {
      unlinkSync(item.target);
    }
    applied.push(item);
  }

  private rollbackChanges(applied: StagedChange[], staged: StagedChange[]): void {
    for (const item of applied.reverse()) {
      if (item.backup) writeFileSync(item.target, item.backup);
      else rmSync(item.target, { force: true });
    }
    for (const item of staged) rmSync(item.temp, { force: true });
  }

  /** 读取 UI 所需的轮次摘要；不回读文件内容。 */
  list(runId: string): Promise<SnapshotTurnList> {
    return this.lock(runId, () => this.listSync(runId));
  }

  private listSync(runId: string): SnapshotTurnList {
    const meta = this.layout.meta(runId);
    const turns: SnapshotTurn[] = [];
    for (const turn of this.layout.turnNumbers(runId).sort((a, b) => a - b)) {
      const dir = this.layout.turnDir(runId, turn);
      const start = this.layout.readManifest(join(dir, 'start.json'), 'start');
      if (!start) continue;
      const end = this.layout.readManifest(join(dir, 'end.json'), 'end');
      const changed = end ? diffIndexes(manifestFiles(start), manifestFiles(end)).length : 0;
      const complete = !!end && start.complete && end.complete;
      turns.push({
        turn,
        startedAt: start.createdAt,
        ...(end ? { endedAt: end.createdAt } : {}),
        files: start.files.length,
        changedFiles: changed,
        complete,
        restorable: complete && !meta?.disabled,
        ...(meta?.disabled ? { reason: meta.disabled } : !end ? { reason: '本轮尚未结束，不能回滚' } : {}),
      });
    }
    return {
      enabled: !meta?.disabled,
      retentionTurns: this.layout.config.maxTurns,
      ...(meta?.disabled ? { reason: meta.disabled } : {}),
      ...(meta?.lastError ? { lastError: meta.lastError, lastErrorAt: meta.lastErrorAt } : {}),
      turns,
    };
  }
  /** 删除一个 run 的全部快照；会话/运行清理调用。 */
  disposeRun(runId: string): Promise<void> {
    return this.lock(runId, () => {
      this.planCache.clearRun(runId);
      rmSync(this.layout.runDir(runId), { recursive: true, force: true });
    });
  }

  /** 清理超过保留期的快照目录。 */
  pruneOlderThan(maxAgeMs: number): number {
    this.planCache.clear();
    return pruneOldRuns(this.layout, maxAgeMs);
  }
}
