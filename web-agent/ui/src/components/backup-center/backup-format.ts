// ui/src/components/backup-center/backup-format.ts —— 备份恢复中心展示格式化与文案映射。
import type { MaintenanceBackupKind, MaintenanceStorageCategory } from '../../generated/contracts';

const UNITS = ['KB', 'MB', 'GB', 'TB'] as const;

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const precision = value >= 100 ? 0 : 1;
  return `${value.toFixed(precision)} ${UNITS[unit]}`;
}

export function formatTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function kindLabel(kind: MaintenanceBackupKind): string {
  if (kind === 'manual') return '人工备份';
  if (kind === 'pre-restore') return '恢复前快照';
  if (kind === 'pre-migration') return '迁移前备份';
  return '启动自动备份';
}

export function kindBadgeClass(kind: MaintenanceBackupKind): string {
  if (kind === 'manual') return 'border-emerald-500/35 text-emerald-700 dark:text-emerald-400';
  if (kind === 'pre-restore') return 'border-amber-500/40 text-amber-700 dark:text-amber-400';
  if (kind === 'pre-migration') return 'border-sky-500/35 text-sky-700 dark:text-sky-400';
  return 'border-border text-muted-foreground';
}

export function categoryLabel(key: MaintenanceStorageCategory['key']): string {
  if (key === 'database') return '数据库与 WAL';
  if (key === 'backups') return '备份目录';
  if (key === 'tenant-backups') return '租户工作区备份';
  if (key === 'migration-backups') return '迁移前备份';
  return '其他文件';
}

export function categoryDetail(key: MaintenanceStorageCategory['key']): string {
  if (key === 'database') return '主库、WAL 与共享内存文件';
  if (key === 'backups') return '启动自动备份、人工备份与恢复前快照';
  if (key === 'tenant-backups') return 'data/tenant-backups 工作区快照';
  if (key === 'migration-backups') return '迁移升级前自动生成的 .sqlite 与配置快照';
  return '其余配置、缓存、日志与运行数据';
}

export function diskStatusLabel(status: string): string {
  if (status === 'ok') return '磁盘充足';
  if (status === 'warning') return '空间偏低';
  if (status === 'critical') return '空间不足';
  return '容量未知';
}

export function diskStatusOk(status: string): boolean {
  return status === 'ok';
}

export function restoreStatusLabel(status: 'applied' | 'failed'): string {
  return status === 'applied' ? '已应用' : '未应用';
}

export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 1000) / 10));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 给可能重复的文本列表生成稳定且无数组下标的 React key（重复项追加出现序号）。 */
export function keyedTexts(items: string[]): { key: string; text: string }[] {
  const seen = new Map<string, number>();
  return items.map((text) => {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return { key: `${text}#${count}`, text };
  });
}
