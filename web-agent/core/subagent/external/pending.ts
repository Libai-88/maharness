import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ExternalAgentChange, ExternalApplyResult } from './change-types';
import type { IsolatedCapture } from './worktree';
import { hashFile, safeExternalPath } from './worktree-fs';

const TTL_MS = 30 * 60 * 1000;
const MAX_PENDING = 8;

interface PendingChange {
  changeId: string;
  digest: string;
  files: ExternalAgentChange['files'];
  baseline: Record<string, string | null>;
  snapshotDir: string;
  baseRoot: string;
  tenantId: string;
  runId?: string;
  createdAt: number;
  applyable: boolean;
  diff: string;
  diffTruncated: boolean;
  filesTruncated: boolean;
}

const pending = new Map<string, PendingChange>();

export function pendingChangesRoot(): string {
  const root = join(tmpdir(), 'maharness-external-changes');
  mkdirSync(root, { recursive: true });
  return root;
}

function dropPending(changeId: string): void {
  const entry = pending.get(changeId);
  if (!entry) return;
  pending.delete(changeId);
  try {
    rmSync(entry.snapshotDir, { recursive: true, force: true });
  } catch {
    /* Windows 延迟释放忽略 */
  }
}

function prunePending(now: number): void {
  for (const [id, entry] of pending) if (entry.createdAt + TTL_MS < now) dropPending(id);
  while (pending.size >= MAX_PENDING) {
    const oldest = [...pending.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!oldest) break;
    dropPending(oldest.changeId);
  }
}

export function clearPendingChanges(): void {
  for (const id of [...pending.keys()]) dropPending(id);
}

export interface RegisterPendingInput {
  capture: IsolatedCapture;
  snapshotDir: string;
  baseRoot: string;
  tenantId: string;
  runId?: string;
  now?: number;
}

/** 登记待确认变更；只有成功登记的变更才允许由 apply_external_changes 应用。 */
export function registerPendingChange(input: RegisterPendingInput): ExternalAgentChange {
  const { capture } = input;
  const applyable = capture.files.length > 0 && !capture.filesTruncated;
  const changeId = randomUUID();
  const change: ExternalAgentChange = {
    changeId,
    digest: capture.digest,
    files: capture.files,
    diff: capture.diff,
    diffTruncated: capture.diffTruncated,
    filesTruncated: capture.filesTruncated,
    applyable,
  };
  if (!applyable) {
    try {
      rmSync(input.snapshotDir, { recursive: true, force: true });
    } catch {
      /* 忽略清理失败 */
    }
    return change;
  }
  const now = input.now ?? Date.now();
  prunePending(now);
  pending.set(changeId, {
    changeId,
    digest: capture.digest,
    files: capture.files,
    baseline: capture.baseline,
    snapshotDir: input.snapshotDir,
    baseRoot: input.baseRoot,
    tenantId: input.tenantId,
    ...(input.runId ? { runId: input.runId } : {}),
    createdAt: now,
    applyable,
    diff: capture.diff,
    diffTruncated: capture.diffTruncated,
    filesTruncated: capture.filesTruncated,
  });
  return change;
}

function rollback(backups: { target: string; content: Buffer | null }[]): void {
  for (const backup of backups) {
    try {
      if (backup.content) writeFileSync(backup.target, backup.content);
      else if (existsSync(backup.target)) unlinkSync(backup.target);
    } catch {
      /* 回滚尽力而为 */
    }
  }
}

export interface ApplyPendingInput {
  changeId: string;
  digest: string;
  tenantId: string;
  runId?: string;
  now?: number;
}

function verifyBaseline(entry: PendingChange): void {
  for (const file of entry.files) {
    const current = hashFile(safeExternalPath(entry.baseRoot, file.path));
    if (current !== entry.baseline[file.path]) throw new Error(`原工作区已变化，停止应用：${file.path}`);
  }
}

function writeFiles(entry: PendingChange): void {
  for (const file of entry.files) {
    const target = safeExternalPath(entry.baseRoot, file.path);
    if (file.status === 'deleted') {
      if (existsSync(target)) unlinkSync(target);
      continue;
    }
    const source = safeExternalPath(entry.snapshotDir, file.path);
    if (hashFile(source) !== file.hash) throw new Error(`变更快照已变化：${file.path}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(source));
  }
}

/** 应用前校验指纹、归属与原工作区基线；任何一步不满足都拒绝写入并保留待确认记录。 */
export function applyPendingChange(input: ApplyPendingInput): ExternalApplyResult {
  const now = input.now ?? Date.now();
  const entry = pending.get(input.changeId);
  if (!entry) throw new Error('变更不存在、已应用或已过期');
  if (entry.createdAt + TTL_MS < now) {
    dropPending(entry.changeId);
    throw new Error('变更已过期，请重新运行外部代理');
  }
  if (entry.digest !== input.digest) throw new Error('变更指纹不匹配，请核对 diff 后重试');
  if (entry.tenantId !== input.tenantId) throw new Error('变更不属于当前租户');
  if (entry.runId && input.runId && entry.runId !== input.runId) throw new Error('变更不属于当前任务');
  if (!entry.applyable) throw new Error('变更文件过多，已禁止自动应用');
  verifyBaseline(entry);
  const backups = entry.files.map((file) => {
    const target = safeExternalPath(entry.baseRoot, file.path);
    return { target, content: existsSync(target) ? readFileSync(target) : null };
  });
  try {
    writeFiles(entry);
  } catch (error) {
    rollback(backups);
    throw error;
  }
  const files = entry.files.map((file) => file.path);
  dropPending(entry.changeId);
  return { changeId: entry.changeId, digest: entry.digest, applied: true, files };
}
