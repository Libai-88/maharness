/** 工作区快照的公开数据模型。 */
import type { SnapshotEntry, SnapshotSkip } from './snapshot-index';

export interface WorkspaceSnapshotOptions {
  dataDir: string;
  projectRoot?: string;
  maxFileBytes?: number;
  maxFiles?: number;
  maxRunBytes?: number;
}

export interface SnapshotConfig {
  maxFileBytes: number;
  maxFiles: number;
  maxRunBytes: number;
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
  skipped: SnapshotSkip[];
}

export interface RunMeta {
  schemaVersion: number;
  workspace: string;
  disabled?: string;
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
  turns: SnapshotTurn[];
}

export interface RewindChange {
  path: string;
  action: 'restore' | 'delete';
  before?: SnapshotEntry;
}

export interface RewindConflict {
  path: string;
  reason: 'manual-change' | 'manual-drift' | 'missing-snapshot' | 'path-unsafe' | 'not-a-file';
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
}

export class SnapshotConflictError extends Error {
  constructor(readonly plan: RewindPlan) {
    super('工作区存在用户改动或快照不完整，已拒绝回滚');
  }
}
