/** 工作区快照的公开数据模型。 */
import type { SnapshotEntry, SnapshotSkip } from './snapshot-index';

export interface WorkspaceSnapshotOptions {
  dataDir: string;
  projectRoot?: string;
  maxFileBytes?: number;
  maxFiles?: number;
  maxRunBytes?: number;
  maxBlobBytes?: number;
  maxMergeConcurrency?: number;
  maxTurns?: number;
}

export interface SnapshotConfig {
  maxFileBytes: number;
  maxFiles: number;
  maxRunBytes: number;
  /** merge blob 的总预算；超限只停止新增 blob，不影响文件级回滚。 */
  maxBlobBytes: number;
  /** 行级合并的进程内并发上限。 */
  maxMergeConcurrency: number;
  maxTurns: number;
}

export interface SnapshotManifest {
  schemaVersion: number;
  runId: string;
  turn: number;
  phase: 'start' | 'end';
  createdAt: number;
  workspace: string;
  complete: boolean;
  files: SnapshotEntry[];
  /** end 清单缓存 start→end 的路径变更数；旧快照没有该字段。 */
  changedFiles?: number;
  skipped: SnapshotSkip[];
}

export interface RunMeta {
  schemaVersion: number;
  workspace: string;
  /** 只有预算类永久失败才写 disabled；临时锁/IO 失败写 lastError，下一轮重试。 */
  disabled?: string;
  lastError?: string;
  lastErrorAt?: number;
  files: number;
  bytes: number;
}

export interface SnapshotTurn {
  turn: number;
  startedAt: number;
  endedAt?: number;
  files: number;
  changedFiles: number;
  complete: boolean;
  restorable: boolean;
  reason?: string;
}

export interface SnapshotTurnList {
  enabled: boolean;
  reason?: string;
  /** 最近一次快照失败；临时错误会在下一轮自动重试，不代表永久禁用。 */
  lastError?: string;
  lastErrorAt?: number;
  /** 该 run 最多保留的轮次数；更早的轮次已清理，不可回滚。 */
  retentionTurns?: number;
  turns: SnapshotTurn[];
}

export interface RewindChange {
  path: string;
  action: 'restore' | 'delete';
  before?: SnapshotEntry;
  /** merge 表示保留用户改动的行级合并；replace 表示整文件替换。 */
  mode?: 'replace' | 'merge';
  currentHash?: string;
  baseHash?: string;
  baseTurn?: number;
  basePath?: string;
}

/** 回滚执行期的暂存项；不进入 API。 */
export interface StagedChange {
  change: RewindChange;
  /** 实际写入目标；restore 保留计划中的大小写，delete 使用当前存在的路径。 */
  target: string;
  temp: string;
  backup?: Buffer;
}

export interface RewindConflict {
  path: string;
  reason: 'manual-change' | 'manual-drift' | 'missing-snapshot' | 'path-unsafe' | 'not-a-file' | 'merge-conflict' | 'merge-unavailable';
}

export interface RewindPlan {
  runId: string;
  turn: number;
  baselineTurn: number;
  changes: RewindChange[];
  conflicts: RewindConflict[];
  skipped: SnapshotSkip[];
  complete: boolean;
}

export interface RewindResult extends RewindPlan {
  restored: number;
  deleted: number;
  /** 按行保留用户改动后恢复的文件数。 */
  merged: number;
}

export class SnapshotConflictError extends Error {
  constructor(readonly plan: RewindPlan) {
    super('工作区存在用户改动或快照不完整，已拒绝回滚');
  }
}
