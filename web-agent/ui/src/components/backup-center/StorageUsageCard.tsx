// ui/src/components/backup-center/StorageUsageCard.tsx —— 数据目录占用分类、顶层排行、磁盘容量与 SQLite 表体积。
import { Database, File, Folder, HardDrive } from 'lucide-react';
import type { MaintenanceDatabaseUsage, MaintenanceStorageCategory, MaintenanceStorageReport } from '../../generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { categoryDetail, categoryLabel, diskStatusLabel, diskStatusOk, formatBytes, percentOf } from './backup-format';

function barClass(status: string): string {
  if (status === 'ok') return 'bg-emerald-500';
  if (status === 'warning') return 'bg-amber-500';
  if (status === 'critical') return 'bg-destructive';
  return 'bg-muted-foreground';
}

function DiskCapacity({ disk }: { disk: MaintenanceStorageReport['disk'] }) {
  const free = disk.freePercent;
  const used = free === null ? null : Math.max(0, Math.min(100, 100 - free));
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <HardDrive className="size-4 text-muted-foreground" aria-hidden="true" />
          磁盘容量
        </p>
        <Badge
          variant="outline"
          className={
            diskStatusOk(disk.status)
              ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
              : 'border-amber-500/40 text-amber-700 dark:text-amber-400'
          }
        >
          {diskStatusLabel(disk.status)}
        </Badge>
      </div>
      {used === null ? (
        <p className="text-xs text-muted-foreground">无法读取数据目录所在分区的容量信息。</p>
      ) : (
        <>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="磁盘已用空间占比"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(used)}
            aria-valuetext={`已用 ${used.toFixed(1)}%，剩余 ${disk.freePercent}%`}
          >
            <div className={`h-full rounded-full ${barClass(disk.status)}`} style={{ width: `${used}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">
            已用 {used.toFixed(1)}% · 剩余 {formatBytes(disk.freeBytes)} / {formatBytes(disk.totalBytes)}（{disk.freePercent}% 可用）
          </p>
          <p className="text-[11px] text-muted-foreground">
            低空间阈值：低于 {disk.thresholds.warningFreePercent}% 提醒、低于 {disk.thresholds.criticalFreePercent}% 告警。
          </p>
        </>
      )}
    </div>
  );
}

function CategoryList({ categories, totalBytes }: { categories: MaintenanceStorageCategory[]; totalBytes: number }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">占用分类（合计 {formatBytes(totalBytes)}）</h3>
      <ul className="flex flex-col gap-2" aria-label="数据目录占用分类">
        {categories.map((category) => {
          const pct = percentOf(category.bytes, totalBytes);
          return (
            <li key={category.key} className="flex flex-col gap-1 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{categoryLabel(category.key)}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {formatBytes(category.bytes)} · {category.files} 个文件 · {pct}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div className="h-full rounded-full bg-[var(--brand-secondary)]" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">{categoryDetail(category.key)}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TopEntries({ entries }: { entries: MaintenanceStorageReport['topEntries'] }) {
  if (!entries.length) return <p className="text-xs text-muted-foreground">数据目录暂无文件。</p>;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">顶层占用排行</h3>
      <ul className="divide-y divide-border/70 rounded-xl border border-border/70 bg-card/50" aria-label="数据目录顶层占用排行">
        {entries.map((entry) => (
          <li key={entry.name} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
            <span className="flex min-w-0 items-start gap-1.5">
              {entry.directory ? (
                <Folder className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <File className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="break-all font-mono">{entry.name}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums text-muted-foreground">
              {formatBytes(entry.bytes)}
              <span className="block text-[10.5px]">{entry.files} 文件</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DatabaseTables({ database }: { database: MaintenanceDatabaseUsage }) {
  const topTables = [...database.tables].sort((a, b) => b.bytes - a.bytes).slice(0, 6);
  const maxBytes = topTables[0]?.bytes ?? 0;
  if (!topTables.length) return <p className="text-xs text-muted-foreground">当前没有可统计的用户表。</p>;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">表体积排行（Top {topTables.length}）</h3>
      <ul className="flex flex-col gap-1.5" aria-label="SQLite 表体积排行">
        {topTables.map((table) => (
          <li key={table.name} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="break-all font-mono">{table.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(table.bytes)}</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className="h-full rounded-full bg-[var(--brand-gold)]" style={{ width: `${percentOf(table.bytes, maxBytes)}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DatabaseSummary({ database }: { database: MaintenanceDatabaseUsage }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/60 p-3.5">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Database className="size-4 text-muted-foreground" aria-hidden="true" />
        SQLite 库体积
      </p>
      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">主库大小</dt>
          <dd className="tabular-nums">{formatBytes(database.sizeBytes)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">WAL 大小</dt>
          <dd className="tabular-nums">{formatBytes(database.walBytes)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">页大小 / 页数</dt>
          <dd className="tabular-nums">
            {database.pageSize} B / {database.pageCount}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">空闲页 / 可回收</dt>
          <dd className="tabular-nums">
            {database.freelistCount} 页 / {formatBytes(database.reclaimableBytes)}
          </dd>
        </div>
      </dl>
      <DatabaseTables database={database} />
    </div>
  );
}

export default function StorageUsageCard({ storage, database }: { storage: MaintenanceStorageReport; database: MaintenanceDatabaseUsage }) {
  return (
    <Card className="settings-card" data-testid="backup-storage-card">
      <CardHeader>
        <p className="settings-form-kicker">存储占用</p>
        <CardTitle>数据目录与库体积</CardTitle>
        <CardDescription>
          数据目录：<span className="break-all font-mono">{storage.dataDir}</span>。只读统计分类占用、顶层条目与 SQLite 体积，
          不修改任何文件。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <DiskCapacity disk={storage.disk} />
          <CategoryList categories={storage.categories} totalBytes={storage.totalBytes} />
          <TopEntries entries={storage.topEntries} />
        </div>
        <div className="min-w-0">
          <DatabaseSummary database={database} />
        </div>
      </CardContent>
    </Card>
  );
}
