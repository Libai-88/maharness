// ui/src/components/backup-center/BackupHealthCard.tsx —— 数据库完整性、容量与待生效恢复状态总览。
import { Database, HardDrive, Loader2, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  MaintenanceBackupPolicy,
  MaintenanceDbStatus,
  MaintenancePendingRestore,
  MaintenanceRestoreHistory,
} from '../../generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Notice } from '../settings-common';
import { diskStatusLabel, diskStatusOk, formatBytes, formatTime, keyedTexts } from './backup-format';

type Tone = 'ok' | 'warn' | 'danger';

function toneBadgeClass(tone: Tone): string {
  if (tone === 'danger') return 'border-destructive/40 text-destructive';
  if (tone === 'warn') return 'border-amber-500/40 text-amber-700 dark:text-amber-400';
  return 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400';
}

function StatTile({ label, value, detail, badge, tone }: { label: string; value: string; detail: string; badge: string; tone: Tone }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border/70 bg-card/60 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <Badge variant="outline" className={toneBadgeClass(tone)}>
          {badge}
        </Badge>
      </div>
      <p className="truncate text-lg font-semibold tabular-nums tracking-tight">{value}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
    </div>
  );
}

function IntegrityIssues({ issues }: { issues: string[] }) {
  if (!issues.length) return <Notice>数据库完整性检查通过（integrity_check 无异常）。</Notice>;
  return (
    <Notice ok={false}>
      <span className="font-medium">数据库完整性检查发现 {issues.length} 项异常：</span>
      <ul className="mt-1 list-disc pl-5 text-xs">
        {keyedTexts(issues.slice(0, 8)).map(({ key, text }) => (
          <li key={key} className="break-words">
            {text}
          </li>
        ))}
      </ul>
      {issues.length > 8 ? <p className="mt-1 text-xs">其余 {issues.length - 8} 项请通过数据库维护 CLI 进一步排查。</p> : null}
    </Notice>
  );
}

function PendingRestoreBanner({
  pending,
  activeAction,
  onCancel,
}: {
  pending: MaintenancePendingRestore;
  activeAction: string | null;
  onCancel: () => void;
}) {
  const busy = activeAction === 'cancel-restore';
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3.5" data-testid="pending-restore-banner">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <RotateCcw className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          已暂存恢复计划，重启应用后生效
        </p>
        <Button variant="outline" size="sm" onClick={onCancel} disabled={activeAction !== null}>
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}
          {busy ? '正在取消…' : '取消待生效恢复'}
        </Button>
      </div>
      <dl className="grid gap-1.5 text-xs text-muted-foreground sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="inline">目标备份：</dt>
          <dd className="inline break-all font-mono text-foreground">{pending.backupName}</dd>
        </div>
        <div>
          <dt className="inline">暂存时间：</dt>
          <dd className="inline text-foreground">{formatTime(pending.requestedAt)}</dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="inline">恢复前安全快照：</dt>
          <dd className="inline break-all font-mono text-foreground">{pending.safetyBackup}</dd>
        </div>
      </dl>
      <p className="text-xs leading-relaxed text-muted-foreground">
        下次启动会再次校验备份完整性与校验和、刷新当前库安全快照，再用临时副本原子替换主库并清理
        WAL/SHM；校验失败会隔离恢复计划并保留当前数据。
      </p>
    </div>
  );
}

function LastRestoreBanner({ last }: { last: MaintenanceRestoreHistory }) {
  if (last.status === 'failed') {
    return (
      <Notice ok={false}>
        最近一次恢复未应用（{formatTime(last.at)}）：{last.reason || '未知原因'}；目标备份 {last.backupName}。
      </Notice>
    );
  }
  return (
    <Notice>
      最近恢复已应用：{last.backupName} · {formatTime(last.at)}
      {last.safetyBackup ? (
        <>
          {' '}
          · 恢复前安全快照 <span className="break-all font-mono">{last.safetyBackup}</span>
        </>
      ) : null}
    </Notice>
  );
}

function PolicyLine({ policy }: { policy: MaintenanceBackupPolicy }) {
  return (
    <p className="text-xs text-muted-foreground">
      保留策略：启动自动备份 {policy.autoKeep} 份 · 人工备份 {policy.manualKeep} 份 · 恢复前安全快照 {policy.safetyKeep} 份。
    </p>
  );
}

function HealthMetrics({ status }: { status: MaintenanceDbStatus }) {
  const disk = status.storage.disk;
  const diskTone: Tone = diskStatusOk(disk.status) ? 'ok' : disk.status === 'warning' ? 'warn' : 'danger';
  const schemaLatest = status.schemaVersion === status.latestSchemaVersion;
  return (
    <fieldset className="grid gap-3 border-0 p-0 sm:grid-cols-2 xl:grid-cols-4">
      <legend className="sr-only">数据库健康指标</legend>
      <StatTile
        label="完整性检查"
        value={status.integrityOk ? '正常' : '需处理'}
        detail={status.integrityOk ? 'integrity_check 无异常' : `${status.issues.length} 项异常，请查看下方详情`}
        badge={status.integrityOk ? '健康' : '异常'}
        tone={status.integrityOk ? 'ok' : 'danger'}
      />
      <StatTile
        label="Schema 版本"
        value={`v${status.schemaVersion}`}
        detail={`应用支持的最新版本 v${status.latestSchemaVersion}`}
        badge={schemaLatest ? '最新' : '可升级'}
        tone={schemaLatest ? 'ok' : 'warn'}
      />
      <StatTile
        label="SQLite 主库"
        value={formatBytes(status.database.sizeBytes)}
        detail={`WAL ${formatBytes(status.database.walBytes)} · 可回收 ${formatBytes(status.database.reclaimableBytes)}`}
        badge={`${status.database.tables.length} 张表`}
        tone="ok"
      />
      <StatTile
        label="磁盘剩余"
        value={formatBytes(disk.freeBytes)}
        detail={
          disk.freePercent === null
            ? `总量 ${formatBytes(disk.totalBytes)}`
            : `可用 ${disk.freePercent}% · 总量 ${formatBytes(disk.totalBytes)}`
        }
        badge={diskStatusLabel(disk.status)}
        tone={diskTone}
      />
    </fieldset>
  );
}

function HealthSummary({ status }: { status: MaintenanceDbStatus }) {
  const latest = status.backups[0];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          <Database className="mr-1 inline size-3.5" aria-hidden="true" />
          可用备份 {status.backups.length} 份{latest ? ` · 最近备份 ${formatTime(latest.modifiedAt)}` : ' · 尚无备份'}
        </span>
        <span>
          <HardDrive className="mr-1 inline size-3.5" aria-hidden="true" />
          数据目录占用 {formatBytes(status.storage.totalBytes)}
        </span>
      </div>
      <PolicyLine policy={status.backupPolicy} />
      {status.integrityOk ? (
        <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          主库可通过备份恢复；待恢复计划与恢复历史可在下方查看。
        </p>
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <ShieldAlert className="size-3.5" aria-hidden="true" />
          检测到主库完整性异常，建议立即创建人工备份并检查备份恢复计划。
        </p>
      )}
    </>
  );
}

export default function BackupHealthCard({
  status,
  activeAction,
  onCancelRestore,
}: {
  status: MaintenanceDbStatus;
  activeAction: string | null;
  onCancelRestore: () => void;
}) {
  return (
    <Card className="settings-card" data-testid="backup-health-card">
      <CardHeader>
        <p className="settings-form-kicker">数据健康</p>
        <CardTitle>完整性、容量与恢复状态</CardTitle>
        <CardDescription>只读检查当前 SQLite 主库、备份目录、磁盘余量与待生效的恢复计划。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <HealthMetrics status={status} />
        <HealthSummary status={status} />
        <IntegrityIssues issues={status.issues} />
        {status.pendingRestore ? (
          <PendingRestoreBanner pending={status.pendingRestore} activeAction={activeAction} onCancel={onCancelRestore} />
        ) : null}
        {status.lastRestore ? <LastRestoreBanner last={status.lastRestore} /> : null}
      </CardContent>
    </Card>
  );
}
