// ui/src/components/backup-center/BackupHistoryCard.tsx —— 迁移前自动备份清单与恢复执行历史。
import { Archive, History } from 'lucide-react';
import type { MaintenanceMigrationBackup, MaintenanceMigrationSummary, MaintenanceRestoreHistory } from '../../generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes, formatTime, restoreStatusLabel } from './backup-format';

function MigrationItem({ item, latest }: { item: MaintenanceMigrationBackup; latest: boolean }) {
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge
          variant="outline"
          className={latest ? 'border-sky-500/35 text-sky-700 dark:text-sky-400' : 'border-border text-muted-foreground'}
        >
          {latest ? '最新迁移前备份' : '历史迁移前备份'}
        </Badge>
        {item.hasConfig ? <Badge variant="outline">含配置快照</Badge> : null}
        {item.hasPlugins ? <Badge variant="outline">含插件快照</Badge> : null}
      </div>
      <p className="break-all font-mono text-xs">{item.name}</p>
      <p className="text-xs text-muted-foreground">
        {formatBytes(item.sizeBytes)} · {formatTime(item.modifiedAt)}
      </p>
    </li>
  );
}

function MigrationList({ summary }: { summary: MaintenanceMigrationSummary }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5" aria-label="迁移前备份">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Archive className="size-4 text-muted-foreground" aria-hidden="true" />
          迁移前自动备份
        </h3>
        <span className="text-xs text-muted-foreground">
          {summary.count} 份 · {formatBytes(summary.totalBytes)}
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        应用启动执行 schema 迁移前自动生成，保存在数据目录内（文件名形如
        agent.db.pre-v2-*.sqlite，含配置与插件伴生快照），这里汇总展示不重复创建。
      </p>
      {summary.items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
          暂无迁移前备份；首次跨 schema 版本升级时会自动生成。
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="迁移前备份列表">
          {summary.items.map((item, index) => (
            <MigrationItem key={item.name} item={item} latest={index === 0} />
          ))}
        </ul>
      )}
    </section>
  );
}

function RestoreHistoryItem({ entry }: { entry: MaintenanceRestoreHistory }) {
  const applied = entry.status === 'applied';
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge
          variant="outline"
          className={applied ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400' : 'border-destructive/40 text-destructive'}
        >
          {restoreStatusLabel(entry.status)}
        </Badge>
        <span className="text-xs text-muted-foreground">{formatTime(entry.at)}</span>
      </div>
      <p className="break-all font-mono text-xs">{entry.backupName}</p>
      {entry.safetyBackup ? (
        <p className="break-all text-[11px] text-muted-foreground">
          恢复前安全快照：<span className="font-mono">{entry.safetyBackup}</span>
        </p>
      ) : null}
      {!applied && entry.reason ? <p className="break-words text-xs text-destructive">{entry.reason}</p> : null}
    </li>
  );
}

function RestoreHistoryList({ history }: { history: MaintenanceRestoreHistory[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5" aria-label="恢复执行历史">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <History className="size-4 text-muted-foreground" aria-hidden="true" />
          恢复执行历史
        </h3>
        <span className="text-xs text-muted-foreground">最近 {history.length} 条</span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        仅在下次启动真正应用暂存恢复时记录结果；应用失败会隔离恢复计划并保留原库，同时在这里留下失败原因。
      </p>
      {history.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
          暂无恢复执行记录。暂存恢复计划后重启应用，应用结果会出现在这里。
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="恢复执行历史列表">
          {history.map((entry) => (
            <RestoreHistoryItem
              key={`${entry.at}-${entry.status}-${entry.backupName}-${entry.safetyBackup ?? 'none'}-${entry.reason ?? ''}`}
              entry={entry}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function BackupHistoryCard({
  migrationBackups,
  restoreHistory,
}: {
  migrationBackups: MaintenanceMigrationSummary;
  restoreHistory: MaintenanceRestoreHistory[];
}) {
  return (
    <Card className="settings-card" data-testid="backup-history-card">
      <CardHeader>
        <p className="settings-form-kicker">迁移与历史</p>
        <CardTitle>迁移前备份与恢复执行记录</CardTitle>
        <CardDescription>汇总迁移升级前自动快照，以及暂存恢复在应用启动时的实际应用结果。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 lg:grid-cols-2">
        <MigrationList summary={migrationBackups} />
        <RestoreHistoryList history={restoreHistory} />
      </CardContent>
    </Card>
  );
}
