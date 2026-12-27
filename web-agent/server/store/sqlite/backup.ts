/** server/store/sqlite/backup.ts —— SQLite 启动备份、轮转、暂存恢复应用与损坏恢复（P5.4 / Wave 5.0） */
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  autoBackupName,
  backupDirOf,
  backupKind,
  isBackupName,
  MANUAL_BACKUP_KEEP,
  SAFETY_BACKUP_KEEP,
} from '../../maintenance/backup-names';
import { applyPendingRestore } from '../../maintenance/restore-apply';
import { listBackupEntries } from '../../maintenance/backup-inspect';
import type { MaintenanceBackupKind } from '../../../contracts/api';

/** 启动备份保留份数（data/backups/ 下最多保留多少份） */
export const BACKUP_KEEP = 7;
const COMPANION_SUFFIXES = ['-wal', '-shm'];

function backupNames(backupDir: string): string[] {
  try {
    return readdirSync(backupDir)
      .filter((file) => isBackupName(file))
      .sort();
  } catch {
    return [];
  }
}

function integrityErrors(file: string): string[] {
  const probe = new Database(file, { readonly: true });
  try {
    const rows = probe.pragma('integrity_check') as { integrity_check: string }[];
    return rows.map((row) => row.integrity_check).filter((row) => row !== 'ok');
  } finally {
    probe.close();
  }
}

function backupDatabase(dbFile: string, backupPath: string): void {
  try {
    copyFileSync(dbFile, backupPath);
    // WAL 内容一并复制（journal_mode=WAL 下主文件可能落后于最新提交）
    for (const suffix of COMPANION_SUFFIXES) {
      if (existsSync(dbFile + suffix)) copyFileSync(dbFile + suffix, backupPath + suffix);
      else {
        try {
          rmSync(backupPath + suffix, { force: true });
        } catch {
          /* 无伴生文件 */
        }
      }
    }
  } catch (err) {
    console.warn('[store] 启动备份失败（继续启动，不影响数据）:', err instanceof Error ? err.message : String(err));
  }
}

function removeBackupFiles(backupDir: string, name: string): void {
  rmSync(join(backupDir, name), { force: true });
  for (const suffix of COMPANION_SUFFIXES) rmSync(join(backupDir, name + suffix), { force: true });
}

function cleanupOrphanCompanions(backupDir: string): void {
  try {
    for (const file of readdirSync(backupDir)) {
      if (!file.endsWith('-wal') && !file.endsWith('-shm')) continue;
      const backupName = file.replace(/-(?:wal|shm)$/, '');
      if (!isBackupName(backupName)) continue;
      if (!existsSync(join(backupDir, backupName))) rmSync(join(backupDir, file), { force: true });
    }
  } catch {
    /* 清理失败不阻断启动 */
  }
}

/** 按 kind 分别轮转：启动 auto 遵循 keep（测试/调用可覆盖），manual 与安全快照各自独立配额。 */
function rotateBackups(backupDir: string, keep: number): void {
  try {
    const limits: Record<MaintenanceBackupKind, number> = {
      auto: keep,
      manual: MANUAL_BACKUP_KEEP,
      'pre-restore': SAFETY_BACKUP_KEEP,
      'pre-migration': SAFETY_BACKUP_KEEP,
    };
    const names = backupNames(backupDir);
    const byKind = new Map<MaintenanceBackupKind, string[]>();
    for (const name of names) {
      const kind = backupKind(name);
      byKind.set(kind, [...(byKind.get(kind) ?? []), name]);
    }
    for (const [kind, list] of byKind) {
      const excess = list.length - Math.max(1, limits[kind]);
      for (const oldest of list.slice(0, Math.max(0, excess))) removeBackupFiles(backupDir, oldest);
    }
    cleanupOrphanCompanions(backupDir);
  } catch {
    /* 轮转失败不阻断启动 */
  }
}

function restoreFromBackups(dbFile: string, backupDir: string): boolean {
  for (const candidate of backupNames(backupDir).reverse()) {
    const src = join(backupDir, candidate);
    try {
      if (integrityErrors(src).length > 0) continue;
      // 校验通过 → 原子换入（先留损坏现场）
      try {
        copyFileSync(dbFile, `${dbFile}.corrupt-${Date.now()}`);
      } catch {
        /* 损坏文件可能已不可读 */
      }
      copyFileSync(src, dbFile);
      for (const suffix of COMPANION_SUFFIXES) {
        try {
          rmSync(dbFile + suffix, { force: true });
        } catch {
          /* 无伴生文件 */
        }
        if (existsSync(src + suffix)) copyFileSync(src + suffix, dbFile + suffix);
      }
      console.log(`[store] 已从备份 ${candidate} 恢复数据库`);
      return true;
    } catch {}
  }
  return false;
}

/** 数据库自动维护：应用暂存恢复 → 启动备份（按 kind 轮转）→ 完整性校验 → 损坏自动恢复。 */
export function autoMaintain(dbFile: string, keep = BACKUP_KEEP): void {
  const restored = applyPendingRestore(dbFile);
  if (restored.applied) console.log(`[store] 已在启动时应用暂存恢复：${restored.backupName}`);
  else if (restored.reason) console.error(`[store] 暂存恢复未应用：${restored.reason}`);
  const backupDir = backupDirOf(dbFile);
  if (!existsSync(dbFile)) return;
  try {
    mkdirSync(backupDir, { recursive: true });
  } catch {
    /* 已存在 */
  }
  backupDatabase(dbFile, join(backupDir, autoBackupName()));
  rotateBackups(backupDir, keep);
  // 完整性校验：损坏则从最近备份恢复
  try {
    const bad = integrityErrors(dbFile);
    if (bad.length === 0) return;
    console.error(`[store] 数据库完整性校验失败: ${bad.slice(0, 5).join('; ')}——尝试从最近备份恢复`);
  } catch (err) {
    console.warn(`[store] 数据库无法只读打开（视为损坏）: ${err instanceof Error ? err.message : String(err)}——尝试从最近备份恢复`);
  }
  if (!restoreFromBackups(dbFile, backupDir)) {
    console.error('[store] 没有可用备份能通过完整性校验——保留损坏现场并继续启动（新写入可能失败）');
  }
}

/** 列出 data/backups/ 下现有备份文件（供管理端点展示） */
export function listBackups(dbFile: string): { name: string; sizeBytes: number; modifiedAt: number }[] {
  return listBackupEntries(dbFile).map(({ name, sizeBytes, modifiedAt }) => ({ name, sizeBytes, modifiedAt }));
}
