/** server/maintenance/backup-service.ts —— 人工备份、删除、暂存恢复与取消恢复的写路径。 */
import { renameSync, rmSync } from 'node:fs';
import type {
  MaintenanceBackupCreateResponse,
  MaintenanceBackupKind,
  MaintenancePendingRestore,
  MaintenanceRestoreCancelResponse,
  MaintenanceRestoreStageResponse,
} from '../../contracts/api';
import type { Store } from '../db';
import { allocateBackupPath, backupPath, MANUAL_BACKUP_KEEP, SAFETY_BACKUP_KEEP } from './backup-names';
import {
  clearPendingRestore,
  findBackupEntry,
  listBackupEntries,
  pendingRestoreMarkerExists,
  readPendingRestore,
  verifyBackupFile,
  writePendingRestore,
} from './backup-inspect';

interface BackupStore {
  schemaVersion: number;
  vacuum: () => void;
  backupTo: (targetFile: string) => Promise<void>;
}

function codedError(message: string, code: string, details?: unknown): Error {
  return Object.assign(new Error(message), { code, ...(details === undefined ? {} : { details }) });
}

function removeBackupFiles(dbFile: string, name: string): void {
  const main = backupPath(dbFile, name);
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${main}${suffix}`, { force: true });
}

/** 只轮转指定 kind，保护当前操作与待恢复目标；其他 kind 不互相挤占配额。 */
function pruneKind(dbFile: string, kind: MaintenanceBackupKind, keep: number, protect: Set<string>): void {
  const entries = listBackupEntries(dbFile).filter((entry) => entry.kind === kind);
  for (const entry of entries.slice(keep)) {
    if (!protect.has(entry.name)) removeBackupFiles(dbFile, entry.name);
  }
}

function cleanupIfFailed(dbFile: string, name: string, error: unknown): never {
  removeBackupFiles(dbFile, name);
  throw error;
}

/** 在线备份先写 .partial 再原子改名，避免列表/崩溃留下半成品文件。 */
async function backupAtomically(store: BackupStore, targetPath: string): Promise<void> {
  const temp = `${targetPath}.partial`;
  rmSync(temp, { force: true });
  try {
    await store.backupTo(temp);
    renameSync(temp, targetPath);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export async function createManualBackup(store: BackupStore, dbFile: string): Promise<MaintenanceBackupCreateResponse> {
  const { name, path } = allocateBackupPath(dbFile, 'manual');
  try {
    store.vacuum();
    await backupAtomically(store, path);
    const verify = verifyBackupFile(dbFile, name);
    if (!verify.ok) {
      throw codedError(`备份校验失败：${verify.issues.join('；')}`, 'BACKUP_CREATE_FAILED', verify.issues);
    }
    const pending = readPendingRestore(dbFile);
    pruneKind(dbFile, 'manual', MANUAL_BACKUP_KEEP, new Set([name, pending?.backupName ?? '']));
    return { ok: true, name, backup: findBackupEntry(dbFile, name) };
  } catch (error) {
    return cleanupIfFailed(dbFile, name, error);
  }
}

export function deleteBackup(dbFile: string, name: string, confirm: boolean): { ok: true; name: string } {
  if (confirm !== true) throw codedError('删除备份需要显式确认', 'CONFIRM_REQUIRED');
  findBackupEntry(dbFile, name);
  const pending = readPendingRestore(dbFile);
  if (pending && (pending.backupName === name || pending.safetyBackup === name)) {
    throw codedError('该备份正被待生效的恢复计划引用，不能删除', 'BACKUP_IN_USE');
  }
  if (listBackupEntries(dbFile).length <= 1) {
    throw codedError('至少需要保留一份可用备份', 'LAST_BACKUP');
  }
  removeBackupFiles(dbFile, name);
  return { ok: true, name };
}

async function createSafetySnapshot(store: BackupStore, dbFile: string): Promise<{ name: string; path: string }> {
  const safety = allocateBackupPath(dbFile, 'pre-restore');
  try {
    await backupAtomically(store, safety.path);
    const verify = verifyBackupFile(dbFile, safety.name);
    if (!verify.ok) {
      throw codedError(`恢复前安全快照校验失败：${verify.issues.join('；')}`, 'BACKUP_CREATE_FAILED', verify.issues);
    }
    return safety;
  } catch (error) {
    return cleanupIfFailed(dbFile, safety.name, error);
  }
}

export async function stageRestore(store: Store & BackupStore, dbFile: string, name: string): Promise<MaintenanceRestoreStageResponse> {
  if (pendingRestoreMarkerExists(dbFile)) {
    throw codedError('已有待生效的恢复计划，请先重启应用或取消后再试', 'RESTORE_ALREADY_PENDING');
  }
  findBackupEntry(dbFile, name);
  const verify = verifyBackupFile(dbFile, name);
  if (!verify.ok) throw codedError(`备份校验失败：${verify.issues.join('；')}`, 'BACKUP_INVALID', verify.issues);
  if (verify.schemaVersion === null || verify.schemaVersion > store.schemaVersion) {
    throw codedError(
      `备份 schema 版本（${verify.schemaVersion ?? '未知'}）高于当前应用（${store.schemaVersion}），无法恢复`,
      'BACKUP_SCHEMA_AHEAD',
    );
  }
  const safety = await createSafetySnapshot(store, dbFile);
  if (pendingRestoreMarkerExists(dbFile)) {
    return cleanupIfFailed(dbFile, safety.name, codedError('已有待生效的恢复计划', 'RESTORE_ALREADY_PENDING'));
  }
  const pendingRestore: MaintenancePendingRestore = {
    backupName: name,
    requestedAt: Date.now(),
    safetyBackup: safety.name,
    sha256: verify.checksum as string,
    schemaVersion: verify.schemaVersion,
  };
  try {
    writePendingRestore(dbFile, pendingRestore);
  } catch (error) {
    return cleanupIfFailed(dbFile, safety.name, error);
  }
  pruneKind(dbFile, 'pre-restore', SAFETY_BACKUP_KEEP, new Set([safety.name]));
  return { ok: true, pendingRestore, backup: findBackupEntry(dbFile, name) };
}

export function cancelRestore(dbFile: string): MaintenanceRestoreCancelResponse {
  return { ok: true, canceled: clearPendingRestore(dbFile) };
}
