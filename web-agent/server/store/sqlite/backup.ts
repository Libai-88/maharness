/** server/store/sqlite/backup.ts —— SQLite 启动备份、轮转与损坏恢复（P5.4） */
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 启动备份保留份数（data/backups/ 下最多保留多少份） */
export const BACKUP_KEEP = 7;
const BACKUP_RE = /^agent-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.db$/;
const BACKUP_COMPANION_RE = /^agent-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.db-(?:wal|shm)$/;
const COMPANION_SUFFIXES = ['-wal', '-shm'];

function dataDirOf(dbFile: string): string {
  return dbFile.slice(0, dbFile.lastIndexOf(process.platform === 'win32' ? '\\' : '/') || undefined) || '.';
}

function backupNames(backupDir: string): string[] {
  try {
    return readdirSync(backupDir)
      .filter((file) => BACKUP_RE.test(file))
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
    for (const suffix of ['-wal', '-shm']) {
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
      if (!BACKUP_COMPANION_RE.test(file)) continue;
      const backupName = file.replace(/-(?:wal|shm)$/, '');
      if (!existsSync(join(backupDir, backupName))) rmSync(join(backupDir, file), { force: true });
    }
  } catch {
    /* 清理失败不阻断启动 */
  }
}

function rotateBackups(backupDir: string, keep: number): void {
  try {
    const files = backupNames(backupDir);
    while (files.length > keep) {
      const oldest = files.shift();
      if (!oldest) break;
      removeBackupFiles(backupDir, oldest);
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
      for (const suffix of ['-wal', '-shm']) {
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

/** 数据库自动维护：启动备份（保留最近 N 份）+ 完整性校验 + 损坏自动恢复。 */
export function autoMaintain(dbFile: string, keep = BACKUP_KEEP): void {
  const backupDir = join(dataDirOf(dbFile), 'backups');
  if (!existsSync(dbFile)) return;
  try {
    mkdirSync(backupDir, { recursive: true });
  } catch {
    /* 已存在 */
  }
  backupDatabase(dbFile, join(backupDir, `agent-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.db`));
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
  const backupDir = join(dataDirOf(dbFile), 'backups');
  try {
    return backupNames(backupDir)
      .reverse()
      .map((name) => {
        const st = statSync(join(backupDir, name));
        return { name, sizeBytes: st.size, modifiedAt: st.mtimeMs };
      });
  } catch {
    return [];
  }
}
