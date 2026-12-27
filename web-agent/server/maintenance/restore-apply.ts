/** server/maintenance/restore-apply.ts —— 下次启动时原子应用暂存的数据库恢复计划。 */
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backupDirOf, backupPath } from './backup-names';
import {
  appendRestoreHistory,
  clearPendingRestore,
  pendingRestoreMarkerExists,
  pendingRestoreMarkerPath,
  readPendingRestore,
  verifyBackupFile,
} from './backup-inspect';
import type { MaintenanceBackupVerify, MaintenancePendingRestore } from '../../contracts/api';

export interface PendingRestoreApplyResult {
  applied: boolean;
  backupName?: string;
  safetyBackup?: string | null;
  reason?: string;
}

function removeSidecars(dbFile: string): void {
  for (const suffix of ['-wal', '-shm']) rmSync(`${dbFile}${suffix}`, { force: true });
}

/** 启动前尚无打开连接：优先 VACUUM INTO 刷新安全快照，失败则保留暂存期已校验的快照。 */
function refreshSafetySnapshot(dbFile: string, safetyName: string): string | null {
  const dir = backupDirOf(dbFile);
  mkdirSync(dir, { recursive: true });
  const safetyPath = join(dir, safetyName);
  if (!existsSync(dbFile)) return existsSync(safetyPath) ? safetyName : null;
  try {
    rmSync(safetyPath, { force: true });
    const db = new Database(dbFile);
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.exec(`VACUUM INTO '${safetyPath.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
    return safetyName;
  } catch {
    return existsSync(safetyPath) ? safetyName : null;
  }
}

function verifyRestoredCopy(path: string, schemaVersion: number): string | null {
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    const issues = (db.pragma('integrity_check') as { integrity_check: string }[])
      .map((row) => row.integrity_check)
      .filter((row) => row !== 'ok');
    if (issues.length) return issues.join('；');
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version !== schemaVersion) return `恢复副本 schema 版本不一致（${version} ≠ ${schemaVersion}）`;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    try {
      db?.close();
    } catch {
      /* 已关闭 */
    }
  }
}

function failPending(dbFile: string, manifest: MaintenancePendingRestore | null, reason: string): PendingRestoreApplyResult {
  const marker = pendingRestoreMarkerPath(dbFile);
  if (existsSync(marker)) {
    try {
      renameSync(marker, join(dirname(dbFile), `restore-pending.failed-${Date.now()}.json`));
    } catch {
      rmSync(marker, { force: true });
    }
  }
  try {
    appendRestoreHistory(dbFile, {
      status: 'failed',
      backupName: manifest?.backupName ?? '(invalid)',
      safetyBackup: manifest?.safetyBackup ?? null,
      schemaVersion: manifest?.schemaVersion ?? null,
      sha256: manifest?.sha256 ?? null,
      at: Date.now(),
      reason,
    });
  } catch {
    /* 历史写入失败不应阻断启动 */
  }
  return { applied: false, ...(manifest ? { backupName: manifest.backupName } : {}), reason };
}

function swapDatabaseFile(dbFile: string, temp: string): void {
  const old = `${dbFile}.restore-old-${Date.now()}-${process.pid}.tmp`;
  if (existsSync(dbFile)) renameSync(dbFile, old);
  try {
    renameSync(temp, dbFile);
  } catch (error) {
    if (existsSync(old)) renameSync(old, dbFile);
    throw error;
  }
  rmSync(old, { force: true });
  removeSidecars(dbFile);
}

/**
 * 在 Store 打开数据库前执行：校验 pending 目标与暂存校验和，刷新当前库安全快照，
 * 用临时副本原子替换主库并清理 WAL/SHM；任何校验失败只隔离标记，不阻断启动。
 */
export function applyPendingRestore(dbFile: string): PendingRestoreApplyResult {
  if (!pendingRestoreMarkerExists(dbFile)) return { applied: false };
  const manifest = readPendingRestore(dbFile);
  if (!manifest) return failPending(dbFile, null, '待恢复计划格式无效');
  let verify: MaintenanceBackupVerify;
  try {
    verify = verifyBackupFile(dbFile, manifest.backupName);
  } catch (error) {
    return failPending(dbFile, manifest, error instanceof Error ? error.message : String(error));
  }
  if (!verify.ok) return failPending(dbFile, manifest, `备份校验失败：${verify.issues.join('；')}`);
  if (verify.checksum !== manifest.sha256) return failPending(dbFile, manifest, '备份文件校验和与暂存记录不一致');
  if (verify.schemaVersion !== manifest.schemaVersion) {
    return failPending(dbFile, manifest, `备份 schema 版本与暂存记录不一致（${verify.schemaVersion} ≠ ${manifest.schemaVersion}）`);
  }
  let target: string;
  try {
    target = backupPath(dbFile, manifest.backupName);
  } catch (error) {
    return failPending(dbFile, manifest, error instanceof Error ? error.message : String(error));
  }
  const safetyBackup = refreshSafetySnapshot(dbFile, manifest.safetyBackup);
  const temp = `${dbFile}.restore-${Date.now()}-${process.pid}.tmp`;
  try {
    copyFileSync(target, temp);
    const copyIssue = verifyRestoredCopy(temp, manifest.schemaVersion);
    if (copyIssue) throw new Error(`恢复副本校验失败：${copyIssue}`);
    swapDatabaseFile(dbFile, temp);
  } catch (error) {
    rmSync(temp, { force: true });
    return failPending(dbFile, manifest, `应用恢复失败：${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    appendRestoreHistory(dbFile, {
      status: 'applied',
      backupName: manifest.backupName,
      safetyBackup,
      schemaVersion: manifest.schemaVersion,
      sha256: manifest.sha256,
      at: Date.now(),
    });
  } catch {
    /* 主库已替换成功；历史写入失败不影响恢复结果 */
  }
  clearPendingRestore(dbFile);
  return { applied: true, backupName: manifest.backupName, safetyBackup };
}
