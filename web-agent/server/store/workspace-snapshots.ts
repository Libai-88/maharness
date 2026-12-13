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
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveInSandbox } from '../../kernel/sandbox';
import { diffIndexes, indexWorkspace, type SnapshotEntry } from './snapshot-index';
import { buildRewindPlan } from './workspace-snapshot-plan';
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

/** 工作区快照管理器：同步文件操作，按 run 串行，避免并发快照互相穿插。 */
export class WorkspaceSnapshots {
  private readonly layout: SnapshotLayout;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(options: WorkspaceSnapshotOptions) {
    this.layout = new SnapshotLayout(options);
  }

  private lock<T>(runId: string, task: () => T): Promise<T> {
    const prior = this.locks.get(runId) ?? Promise.resolve();
    const next = prior.then(task, task);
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

  /** 轮次第一次写工具前调用；重复调用幂等。失败只禁用该 run，不影响任务执行。 */
  beginTurn(runId: string, turn: number, workspace: string): Promise<void> {
    return this.lock(runId, () => {
      try {
        this.beginTurnSync(runId, turn, workspace);
      } catch (error) {
        this.layout.disable(runId, workspace, error instanceof Error ? error.message : String(error));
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
  }

  /** checkpoint 落盘前调用；没有 start 或已经写过 end 时幂等。 */
  endTurn(runId: string, turn: number, workspace: string): Promise<void> {
    return this.lock(runId, () => {
      try {
        this.endTurnSync(runId, turn, workspace);
      } catch (error) {
        this.layout.disable(runId, workspace, error instanceof Error ? error.message : String(error));
      }
    });
  }

  private endTurnSync(runId: string, turn: number, workspace: string): void {
    const dir = this.layout.turnDir(runId, turn);
    if (!existsSync(join(dir, 'start.json')) || existsSync(join(dir, 'end.json'))) return;
    const index = indexWorkspace(workspace, this.layout.indexOptions);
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

  /** 读取回滚预览；不写任何文件。 */
  plan(runId: string, turn: number, workspace: string): Promise<RewindPlan> {
    return this.lock(runId, () => this.planSync(runId, turn, workspace));
  }

  private planSync(runId: string, turn: number, workspace: string): RewindPlan {
    return buildRewindPlan(this.layout, runId, turn, workspace);
  }

  /** 执行回滚；先预检全部路径，再 staging，最后原子替换。 */
  apply(runId: string, turn: number, workspace: string): Promise<RewindResult> {
    return this.lock(runId, () => this.applySync(runId, turn, workspace));
  }

  private applySync(runId: string, turn: number, workspace: string): RewindResult {
    const plan = this.planSync(runId, turn, workspace);
    if (plan.conflicts.length || !plan.complete) throw new SnapshotConflictError(plan);
    const staged: { change: RewindChange; temp: string; backup?: Buffer }[] = [];
    try {
      for (const change of plan.changes) this.stageChange(staged, runId, turn, workspace, change, plan);
    } catch (error) {
      for (const item of staged) rmSync(item.temp, { force: true });
      throw error;
    }
    const applied: typeof staged = [];
    try {
      for (const item of staged) this.commitChange(item, workspace, applied);
    } catch (error) {
      this.rollbackChanges(applied, staged, workspace);
      throw error;
    }
    const restored = plan.changes.filter((item) => item.action === 'restore').length;
    const deleted = plan.changes.filter((item) => item.action === 'delete').length;
    writeJson(join(this.layout.runDir(runId), 'rewind.json'), { turn, at: Date.now(), restored, deleted });
    return { ...plan, restored, deleted };
  }

  private stageChange(
    staged: { change: RewindChange; temp: string; backup?: Buffer }[],
    runId: string,
    turn: number,
    workspace: string,
    change: RewindChange,
    plan: RewindPlan,
  ): void {
    const abs = resolveInSandbox(workspace, change.path);
    if (existsSync(abs) && !statSync(abs).isFile())
      throw new SnapshotConflictError({ ...plan, conflicts: [{ path: change.path, reason: 'not-a-file' }] });
    const current = existsSync(abs) ? readFileSync(abs) : undefined;
    const temp = `${abs}.${randomUUID()}.rewind.tmp`;
    if (change.action === 'restore') {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(temp, readFileSync(snapshotFile(this.layout.turnDir(runId, turn), change.path)));
    }
    staged.push({ change, temp, backup: current });
  }

  private commitChange(
    item: { change: RewindChange; temp: string },
    workspace: string,
    applied: { change: RewindChange; temp: string; backup?: Buffer }[],
  ): void {
    const abs = resolveInSandbox(workspace, item.change.path);
    if (item.change.action === 'restore') {
      rmSync(abs, { force: true });
      renameSync(item.temp, abs);
    } else if (existsSync(abs)) {
      unlinkSync(abs);
    }
    applied.push(item as { change: RewindChange; temp: string; backup?: Buffer });
  }

  private rollbackChanges(
    applied: { change: RewindChange; temp: string; backup?: Buffer }[],
    staged: { change: RewindChange; temp: string; backup?: Buffer }[],
    workspace: string,
  ): void {
    for (const item of applied.reverse()) {
      const abs = resolveInSandbox(workspace, item.change.path);
      if (item.backup) writeFileSync(abs, item.backup);
      else rmSync(abs, { force: true });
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
    return { enabled: !meta?.disabled, ...(meta?.disabled ? { reason: meta.disabled } : {}), turns };
  }

  /** 删除一个 run 的全部快照；会话/运行清理调用。 */
  disposeRun(runId: string): Promise<void> {
    return this.lock(runId, () => rmSync(this.layout.runDir(runId), { recursive: true, force: true }));
  }

  /** 清理超过保留期的快照目录。 */
  pruneOlderThan(maxAgeMs: number): number {
    let removed = 0;
    let names: string[];
    try {
      names = readdirSync(this.layout.root);
    } catch {
      return 0;
    }
    const cutoff = Date.now() - Math.max(0, maxAgeMs);
    for (const name of names) {
      const dir = join(this.layout.root, name);
      try {
        if (statSync(dir).mtimeMs < cutoff) {
          rmSync(dir, { recursive: true, force: true });
          removed++;
        }
      } catch {
        /* 单目录清理失败不阻断其他目录 */
      }
    }
    return Math.max(removed, 0);
  }
}
