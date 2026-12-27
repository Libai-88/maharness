/** server/maintenance/backup-names.ts —— 数据库备份文件命名、分类与保留策略常量。 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MaintenanceBackupKind } from '../../contracts/api';

export const AUTO_BACKUP_KEEP = 7;
export const MANUAL_BACKUP_KEEP = 10;
export const SAFETY_BACKUP_KEEP = 5;

// 兼容历史启动备份 agent-YYYY-MM-DDTHH-MM-SS.db；新人工/安全备份追加毫秒与 kind 后缀。
const BACKUP_NAME_RE = /^agent-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})(?:-(\d{3}))?(?:-(manual|pre-restore|pre-migration))?\.db$/;

export function backupDirOf(dbFile: string): string {
  return join(dirname(dbFile), 'backups');
}

export function isBackupName(name: string): boolean {
  return BACKUP_NAME_RE.test(name);
}

export function backupKind(name: string): MaintenanceBackupKind {
  const match = BACKUP_NAME_RE.exec(name);
  const suffix = match?.[3];
  return suffix === 'manual' || suffix === 'pre-restore' || suffix === 'pre-migration' ? suffix : 'auto';
}

export function backupPath(dbFile: string, name: string): string {
  if (!isBackupName(name)) {
    throw Object.assign(new Error('备份文件名无效'), { code: 'INVALID_BACKUP_NAME' });
  }
  return join(backupDirOf(dbFile), name);
}

/** 启动自动备份沿用旧命名，确保既有轮转与恢复测试/数据兼容。 */
export function autoBackupName(now = Date.now()): string {
  return `agent-${new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19)}.db`;
}

/** 人工与安全备份带毫秒与 kind；同毫秒冲突时在调用侧做存在性检查。 */
export function namedBackupName(kind: Exclude<MaintenanceBackupKind, 'auto'>, now = Date.now()): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 23);
  return `agent-${stamp}-${kind}.db`;
}

/** 在备份目录内分配一个当前不存在的 kind 备份路径（毫秒递增消解同毫秒冲突）。 */
export function allocateBackupPath(
  dbFile: string,
  kind: Exclude<MaintenanceBackupKind, 'auto'>,
  now = Date.now(),
): { name: string; path: string } {
  const dir = backupDirOf(dbFile);
  mkdirSync(dir, { recursive: true });
  for (let offset = 0; offset < 1000; offset += 1) {
    const name = namedBackupName(kind, now + offset);
    const path = join(dir, name);
    if (!existsSync(path)) return { name, path };
  }
  throw Object.assign(new Error('无法分配唯一备份文件名'), { code: 'BACKUP_NAME_EXHAUSTED' });
}
