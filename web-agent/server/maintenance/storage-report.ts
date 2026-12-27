/** server/maintenance/storage-report.ts —— 数据目录占用分类、顶层排行、磁盘余量与 SQLite 库体积。 */
import { type Dirent, lstatSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  MaintenanceDatabaseUsage,
  MaintenanceStorageCategory,
  MaintenanceStorageEntry,
  MaintenanceStorageReport,
} from '../../contracts/api';
import { readStorageSnapshot } from '../routes/health';

interface DirStats {
  bytes: number;
  files: number;
}

function emptyStats(): DirStats {
  return { bytes: 0, files: 0 };
}

function readEntries(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function fileStat(path: string): DirStats {
  try {
    const stat = statSync(path);
    return stat.isFile() ? { bytes: stat.size, files: 1 } : emptyStats();
  } catch {
    return emptyStats();
  }
}

/** 统计目录递归占用；符号链接按自身条目计，不跟随进入以避免环。 */
function dirStats(path: string, depth = 0): DirStats {
  if (depth > 32) return emptyStats();
  const total = emptyStats();
  for (const entry of readEntries(path)) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) {
      const nested = dirStats(full, depth + 1);
      total.bytes += nested.bytes;
      total.files += nested.files;
      continue;
    }
    if (entry.isSymbolicLink()) {
      try {
        const stat = lstatSync(full);
        total.bytes += stat.size;
        total.files += 1;
      } catch {
        /* 忽略瞬态条目 */
      }
      continue;
    }
    if (entry.isFile()) {
      try {
        const stat = statSync(full);
        total.bytes += stat.size;
        total.files += 1;
      } catch {
        /* 忽略瞬态条目 */
      }
    }
  }
  return total;
}

function sumCategory(key: MaintenanceStorageCategory['key'], stats: DirStats): MaintenanceStorageCategory {
  return { key, bytes: stats.bytes, files: stats.files };
}

function migrationPrefix(dbFile: string): string {
  return `${basename(dbFile)}.pre-v2-`;
}

function migrationStats(dbFile: string): DirStats {
  const dir = dirname(dbFile);
  const prefix = migrationPrefix(dbFile);
  try {
    const total = emptyStats();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const file = fileStat(join(dir, name));
      total.bytes += file.bytes;
      total.files += file.files;
    }
    return total;
  } catch {
    return emptyStats();
  }
}

function topEntries(dataDir: string, limit = 8): MaintenanceStorageEntry[] {
  const rows: MaintenanceStorageEntry[] = readEntries(dataDir).map((entry) => {
    const full = join(dataDir, entry.name);
    const directory = entry.isDirectory();
    const stats = directory ? dirStats(full) : fileStat(full);
    return { name: entry.name, bytes: stats.bytes, files: stats.files, directory };
  });
  return rows.sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

function otherStats(dbFile: string, dataDir: string): DirStats {
  const dbBase = basename(dbFile);
  const prefix = migrationPrefix(dbFile);
  const excluded = new Set([dbBase, `${dbBase}-wal`, `${dbBase}-shm`, 'backups', 'tenant-backups']);
  const total = emptyStats();
  for (const entry of readEntries(dataDir)) {
    if (excluded.has(entry.name) || entry.name.startsWith(prefix)) continue;
    const full = join(dataDir, entry.name);
    const stats = entry.isDirectory() ? dirStats(full) : fileStat(full);
    total.bytes += stats.bytes;
    total.files += stats.files;
  }
  return total;
}

function databaseFileStats(dbFile: string): DirStats {
  const total = emptyStats();
  for (const path of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
    const file = fileStat(path);
    total.bytes += file.bytes;
    total.files += file.files;
  }
  return total;
}

export function buildDatabaseUsage(
  stats: {
    sizeBytes: number;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    reclaimableBytes: number;
    tables: { name: string; bytes: number }[];
  },
  dbFile: string,
): MaintenanceDatabaseUsage {
  return {
    sizeBytes: stats.sizeBytes,
    walBytes: fileStat(`${dbFile}-wal`).bytes,
    pageSize: stats.pageSize,
    pageCount: stats.pageCount,
    freelistCount: stats.freelistCount,
    reclaimableBytes: stats.reclaimableBytes,
    tables: stats.tables,
  };
}

/** 汇总 data 目录分类占用、顶层占用排行与磁盘容量，全部只读不修改文件。 */
export function buildStorageReport(dbFile: string, dataDir: string): MaintenanceStorageReport {
  const backupsDir = join(dirname(dbFile), 'backups');
  const categories: MaintenanceStorageCategory[] = [
    sumCategory('database', databaseFileStats(dbFile)),
    sumCategory('backups', dirStats(backupsDir)),
    sumCategory('tenant-backups', dirStats(join(dataDir, 'tenant-backups'))),
    sumCategory('migration-backups', migrationStats(dbFile)),
    sumCategory('other', otherStats(dbFile, dataDir)),
  ];
  const snapshot = readStorageSnapshot(dataDir);
  return {
    dataDir,
    totalBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
    categories,
    topEntries: topEntries(dataDir),
    disk: {
      status: snapshot.status,
      totalBytes: snapshot.totalBytes,
      freeBytes: snapshot.freeBytes,
      freePercent: snapshot.freePercent,
      thresholds: snapshot.thresholds,
    },
  };
}
