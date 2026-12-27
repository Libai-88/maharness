/** server/maintenance/backup-inspect.ts —— 备份只读核查、迁移前备份清单与恢复暂存元数据。 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  MaintenanceBackup,
  MaintenanceBackupVerify,
  MaintenanceMigrationBackup,
  MaintenancePendingRestore,
  MaintenanceRestoreHistory,
} from '../../contracts/api';
import { backupDirOf, backupKind, backupPath, isBackupName } from './backup-names';

const PENDING_FILE = 'restore-pending.json';
const HISTORY_FILE = 'restore-history.json';
const REQUIRED_TABLES = ['sessions', 'messages'];

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function tableNames(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function countInTable(db: Database.Database, table: string): number | null {
  try {
    return Number((db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n);
  } catch {
    return null;
  }
}

function inspectOpenDatabase(path: string): Pick<MaintenanceBackupVerify, 'issues' | 'schemaVersion' | 'tables' | 'sessions' | 'messages'> {
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    const integrity = (db.pragma('integrity_check') as { integrity_check: string }[])
      .map((row) => row.integrity_check)
      .filter((row) => row !== 'ok');
    const schemaVersion = Number(db.pragma('user_version', { simple: true }));
    const tables = tableNames(db);
    const missing = REQUIRED_TABLES.filter((table) => !tables.includes(table));
    const issues = [...integrity];
    if (missing.length) issues.push(`缺少应用数据表: ${missing.join(', ')}`);
    return {
      issues,
      schemaVersion,
      tables: tables.length,
      sessions: missing.includes('sessions') ? null : countInTable(db, 'sessions'),
      messages: missing.includes('messages') ? null : countInTable(db, 'messages'),
    };
  } catch (error) {
    return {
      issues: [`无法打开数据库：${error instanceof Error ? error.message : String(error)}`],
      schemaVersion: null,
      tables: null,
      sessions: null,
      messages: null,
    };
  } finally {
    try {
      db?.close();
    } catch {
      /* 已关闭 */
    }
  }
}

/** 校验备份文件：文件名边界、SHA-256、SQLite integrity_check、应用必需表和行数。 */
export function verifyBackupFile(dbFile: string, name: string): MaintenanceBackupVerify {
  const path = backupPath(dbFile, name);
  if (!existsSync(path)) throw codedError('备份文件不存在', 'BACKUP_NOT_FOUND');
  const stat = statSync(path);
  const checksum = sha256File(path);
  const inspected = inspectOpenDatabase(path);
  return {
    ok: inspected.issues.length === 0,
    name,
    kind: backupKind(name),
    sizeBytes: stat.size,
    modifiedAt: stat.mtimeMs,
    checksum,
    ...inspected,
  };
}

export function listBackupEntries(dbFile: string): MaintenanceBackup[] {
  const dir = backupDirOf(dbFile);
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isBackupName(entry.name))
      .map((entry) => {
        const stat = statSync(join(dir, entry.name));
        return {
          name: entry.name,
          kind: backupKind(entry.name),
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
        };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

export function findBackupEntry(dbFile: string, name: string): MaintenanceBackup {
  if (!isBackupName(name)) throw codedError('备份文件名无效', 'INVALID_BACKUP_NAME');
  const path = backupPath(dbFile, name);
  if (!existsSync(path)) throw codedError('备份文件不存在', 'BACKUP_NOT_FOUND');
  const stat = statSync(path);
  return { name, kind: backupKind(name), sizeBytes: stat.size, modifiedAt: stat.mtimeMs };
}

/** 列出迁移前自动生成的 <db>.pre-v2-*.sqlite 备份（含 config/plugins 快照标记）。 */
export function listMigrationBackups(dbFile: string): MaintenanceMigrationBackup[] {
  const dir = dirname(dbFile);
  const prefix = `${basename(dbFile)}.pre-v2-`;
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.sqlite'))
      .map((name) => {
        const path = join(dir, name);
        const stat = statSync(path);
        return {
          name,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
          hasConfig: existsSync(`${path}.config.json`),
          hasPlugins: existsSync(`${path}.plugins.json`),
        };
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  } catch {
    return [];
  }
}

export function pendingRestoreMarkerPath(dbFile: string): string {
  return join(dirname(dbFile), PENDING_FILE);
}

export function pendingRestoreMarkerExists(dbFile: string): boolean {
  return existsSync(pendingRestoreMarkerPath(dbFile));
}

function isPendingRestore(value: unknown): value is MaintenancePendingRestore {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.backupName === 'string' &&
    isBackupName(row.backupName) &&
    typeof row.requestedAt === 'number' &&
    Number.isFinite(row.requestedAt) &&
    typeof row.safetyBackup === 'string' &&
    isBackupName(row.safetyBackup) &&
    typeof row.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(row.sha256) &&
    typeof row.schemaVersion === 'number'
  );
}

export function readPendingRestore(dbFile: string): MaintenancePendingRestore | null {
  try {
    const parsed = JSON.parse(readFileSync(pendingRestoreMarkerPath(dbFile), 'utf8')) as unknown;
    return isPendingRestore(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writePendingRestore(dbFile: string, manifest: MaintenancePendingRestore): void {
  const marker = pendingRestoreMarkerPath(dbFile);
  if (existsSync(marker)) throw codedError('已有待生效的恢复计划，请先重启或取消', 'RESTORE_ALREADY_PENDING');
  const temp = `${marker}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, JSON.stringify(manifest, null, 2), 'utf8');
  renameSync(temp, marker);
}

export function clearPendingRestore(dbFile: string): boolean {
  const marker = pendingRestoreMarkerPath(dbFile);
  if (!existsSync(marker)) return false;
  rmSync(marker, { force: true });
  return true;
}

function historyPath(dbFile: string): string {
  return join(dirname(dbFile), HISTORY_FILE);
}

export function readRestoreHistory(dbFile: string): MaintenanceRestoreHistory[] {
  try {
    const parsed = JSON.parse(readFileSync(historyPath(dbFile), 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (row): row is MaintenanceRestoreHistory =>
        !!row &&
        typeof row === 'object' &&
        ((row as { status?: unknown }).status === 'applied' || (row as { status?: unknown }).status === 'failed') &&
        typeof (row as { backupName?: unknown }).backupName === 'string' &&
        typeof (row as { at?: unknown }).at === 'number',
    );
  } catch {
    return [];
  }
}

export function appendRestoreHistory(dbFile: string, entry: MaintenanceRestoreHistory): void {
  const next = [entry, ...readRestoreHistory(dbFile)].slice(0, 20);
  const path = historyPath(dbFile);
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(temp, path);
}

export function buildMigrationSummary(items: MaintenanceMigrationBackup[]): {
  count: number;
  totalBytes: number;
  latest: MaintenanceMigrationBackup | null;
} {
  return {
    count: items.length,
    totalBytes: items.reduce((sum, item) => sum + item.sizeBytes, 0),
    latest: items[0] ?? null,
  };
}
