// ui/src/components/backup-center/BackupListCard.tsx —— 备份清单：筛选/搜索、校验、下载、暂存恢复与删除。
import { useMemo, useState } from 'react';
import { CheckCircle2, Download, Loader2, RotateCcw, Search, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import type {
  MaintenanceBackup,
  MaintenanceBackupKind,
  MaintenanceBackupVerify,
  MaintenancePendingRestore,
} from '../../generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatBytes, formatTime, keyedTexts, kindBadgeClass, kindLabel } from './backup-format';

type KindFilter = 'all' | MaintenanceBackupKind;

interface BackupListProps {
  backups: MaintenanceBackup[];
  pendingRestore: MaintenancePendingRestore | null;
  activeAction: string | null;
  verifyResults: Record<string, MaintenanceBackupVerify>;
  onVerify: (name: string) => void;
  onDownload: (name: string) => void;
  onRestore: (backup: MaintenanceBackup) => void;
  onDelete: (backup: MaintenanceBackup) => void;
}

const FILTERS: { key: KindFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'manual', label: '人工' },
  { key: 'auto', label: '自动' },
  { key: 'pre-restore', label: '恢复前快照' },
];

function BackupRowHeader({
  backup,
  isPendingTarget,
  isSafetyTarget,
}: {
  backup: MaintenanceBackup;
  isPendingTarget: boolean;
  isSafetyTarget: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={kindBadgeClass(backup.kind)}>
          {kindLabel(backup.kind)}
        </Badge>
        {isPendingTarget ? (
          <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
            待恢复目标
          </Badge>
        ) : null}
        {isSafetyTarget ? (
          <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
            待恢复安全快照
          </Badge>
        ) : null}
      </div>
      <p className="break-all font-mono text-xs leading-relaxed text-foreground" data-testid="backup-file-name">
        {backup.name}
      </p>
      <p className="text-xs text-muted-foreground">
        {formatBytes(backup.sizeBytes)} · {formatTime(backup.modifiedAt)}
      </p>
    </div>
  );
}

function VerifyResult({ verify }: { verify: MaintenanceBackupVerify }) {
  if (verify.ok) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-emerald-700 dark:text-emerald-400" role="status">
        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
        <span>
          校验通过 · schema v{verify.schemaVersion ?? '?'} · 会话 {verify.sessions ?? '—'} · 消息 {verify.messages ?? '—'} · 表{' '}
          {verify.tables ?? '—'}
        </span>
        {verify.checksum ? (
          <span className="break-all font-mono text-muted-foreground">SHA-256 {verify.checksum.slice(0, 16)}…</span>
        ) : null}
      </p>
    );
  }
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-destructive/35 bg-destructive/5 px-2.5 py-2 text-xs text-destructive"
      role="alert"
    >
      <p className="flex items-center gap-1.5 font-medium">
        <XCircle className="size-3.5 shrink-0" aria-hidden="true" />
        校验未通过（{verify.issues.length} 项）
      </p>
      <ul className="list-disc pl-5">
        {keyedTexts(verify.issues.slice(0, 4)).map(({ key, text }) => (
          <li key={key} className="break-words">
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ActionGate {
  disabled: boolean;
  hint: string;
}

interface BackupActionsProps {
  backup: MaintenanceBackup;
  disabled: boolean;
  restore: ActionGate;
  remove: ActionGate;
  activeAction: string | null;
  handlers: Pick<BackupListProps, 'onVerify' | 'onDownload' | 'onRestore' | 'onDelete'>;
}

function BackupActions({ backup, disabled, restore, remove, activeAction, handlers }: BackupActionsProps) {
  const verifying = activeAction === `verify:${backup.name}`;
  const downloading = activeAction === `download:${backup.name}`;
  const staging = activeAction === `stage:${backup.name}`;
  const deleting = activeAction === `delete:${backup.name}`;
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => handlers.onVerify(backup.name)} disabled={disabled}>
        {verifying ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
        {verifying ? '校验中…' : '校验'}
      </Button>
      <Button variant="outline" size="sm" onClick={() => handlers.onDownload(backup.name)} disabled={disabled}>
        {downloading ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
        {downloading ? '下载中…' : '下载'}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => handlers.onRestore(backup)}
        disabled={disabled || restore.disabled}
        title={restore.disabled ? restore.hint : '暂存恢复计划，下次启动应用'}
      >
        {staging ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}
        {staging ? '暂存中…' : '恢复…'}
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="text-destructive hover:text-destructive"
        onClick={() => handlers.onDelete(backup)}
        disabled={disabled || remove.disabled}
        title={remove.disabled ? remove.hint : '删除这份备份'}
      >
        {deleting ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
        {deleting ? '删除中…' : '删除…'}
      </Button>
    </div>
  );
}

function restoreDisabledReason(pending: MaintenancePendingRestore | null, verify?: MaintenanceBackupVerify) {
  if (pending) return '已有待生效的恢复计划，请先重启应用或取消该计划';
  if (verify && !verify.ok) return '该备份校验未通过，不能作为恢复目标';
  return '';
}

function BackupRow({
  backup,
  backupsCount,
  pendingRestore,
  activeAction,
  verify,
  ...handlers
}: {
  backup: MaintenanceBackup;
  backupsCount: number;
  pendingRestore: MaintenancePendingRestore | null;
  activeAction: string | null;
  verify?: MaintenanceBackupVerify;
} & Pick<BackupListProps, 'onVerify' | 'onDownload' | 'onRestore' | 'onDelete'>) {
  const isPendingTarget = pendingRestore?.backupName === backup.name;
  const isSafetyTarget = pendingRestore?.safetyBackup === backup.name;
  const restoreHint = restoreDisabledReason(pendingRestore, verify);
  const deleteHint =
    isPendingTarget || isSafetyTarget ? '该备份被待生效的恢复计划引用，不能删除' : backupsCount <= 1 ? '至少需要保留一份可用备份' : '';
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/50 p-3" data-testid="backup-row">
      <div className="flex flex-col gap-2.5">
        <BackupRowHeader backup={backup} isPendingTarget={isPendingTarget} isSafetyTarget={isSafetyTarget} />
        <BackupActions
          backup={backup}
          disabled={activeAction !== null}
          restore={{ disabled: restoreHint !== '', hint: restoreHint }}
          remove={{ disabled: deleteHint !== '', hint: deleteHint }}
          activeAction={activeAction}
          handlers={handlers}
        />
      </div>
      {verify ? <VerifyResult verify={verify} /> : null}
    </li>
  );
}

function FilterBar({
  backups,
  filter,
  query,
  onFilter,
  onQuery,
}: {
  backups: MaintenanceBackup[];
  filter: KindFilter;
  query: string;
  onFilter: (filter: KindFilter) => void;
  onQuery: (query: string) => void;
}) {
  const counts = useMemo(() => {
    const countsMap: Record<KindFilter, number> = { all: backups.length, manual: 0, auto: 0, 'pre-restore': 0, 'pre-migration': 0 };
    for (const backup of backups) countsMap[backup.kind] += 1;
    return countsMap;
  }, [backups]);
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card/50 p-3">
      <fieldset className="flex flex-wrap items-center gap-1.5 border-0 p-0">
        <legend className="sr-only">按备份类型筛选</legend>
        {FILTERS.map((item) => (
          <Button
            key={item.key}
            type="button"
            size="sm"
            variant={filter === item.key ? 'secondary' : 'outline'}
            aria-pressed={filter === item.key}
            onClick={() => onFilter(item.key)}
          >
            {item.label}（{counts[item.key]}）
          </Button>
        ))}
      </fieldset>
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="按备份文件名搜索…"
          aria-label="筛选备份文件名"
          className="h-8 pl-8 text-sm"
        />
      </div>
    </div>
  );
}

function BackupRows(
  props: BackupListProps & {
    filter: KindFilter;
    query: string;
    filtered: MaintenanceBackup[];
    onFilter: (filter: KindFilter) => void;
    onQuery: (query: string) => void;
  },
) {
  const { backups, pendingRestore, activeAction, verifyResults, filter, query, filtered, onFilter, onQuery } = props;
  return (
    <>
      <FilterBar backups={backups} filter={filter} query={query} onFilter={onFilter} onQuery={onQuery} />
      <ul className="flex flex-col gap-2.5" aria-label="数据库备份列表">
        {filtered.map((backup) => (
          <BackupRow
            key={backup.name}
            backup={backup}
            backupsCount={backups.length}
            pendingRestore={pendingRestore}
            activeAction={activeAction}
            verify={verifyResults[backup.name]}
            onVerify={props.onVerify}
            onDownload={props.onDownload}
            onRestore={props.onRestore}
            onDelete={props.onDelete}
          />
        ))}
      </ul>
    </>
  );
}

function BackupListView(
  props: BackupListProps & {
    filter: KindFilter;
    query: string;
    filtered: MaintenanceBackup[];
    onFilter: (filter: KindFilter) => void;
    onQuery: (query: string) => void;
  },
) {
  if (props.backups.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-sm text-muted-foreground">
        还没有可用的数据库备份。点击上方「立即备份」创建第一份可校验、可下载、可恢复的备份。
      </p>
    );
  }
  if (props.filtered.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
        没有符合当前筛选的备份。
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            props.onFilter('all');
            props.onQuery('');
          }}
        >
          清除筛选
        </Button>
      </div>
    );
  }
  return <BackupRows {...props} />;
}

export default function BackupListCard(props: BackupListProps) {
  const [filter, setFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      props.backups.filter((backup) => (filter === 'all' || backup.kind === filter) && backup.name.toLowerCase().includes(normalizedQuery)),
    [props.backups, filter, normalizedQuery],
  );
  return (
    <Card className="settings-card" data-testid="backup-list-card">
      <CardHeader>
        <p className="settings-form-kicker">备份清单</p>
        <CardTitle>创建、校验与恢复数据库备份</CardTitle>
        <CardDescription>
          通过 SQLite 在线备份生成并立即做完整性校验；恢复不会立刻覆盖当前库，而是先创建恢复前安全快照、暂存计划，并在下次启动时原子应用。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <BackupListView {...props} filter={filter} query={query} filtered={filtered} onFilter={setFilter} onQuery={setQuery} />
      </CardContent>
    </Card>
  );
}
