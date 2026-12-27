import { useEffect, useState } from 'react';
import { AlertTriangle, Check, CheckCheck, ChevronDown, ShieldAlert } from 'lucide-react';
import type { AutomationAlert, AutomationAlertCounts, AutomationAlertPolicy } from '../../automation-alerts-types';
import { formatTime } from '../../automation-view';
import { Notice } from '../settings-common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

const SEVERITY_LABELS: Record<string, string> = { warning: '警告', critical: '严重' };
const STATUS_LABELS: Record<string, string> = { open: '待处理', acknowledged: '已确认', resolved: '已解决' };

function severityClass(alert: AutomationAlert): string {
  return alert.severity === 'critical'
    ? 'border border-destructive/30 bg-destructive/10 text-destructive'
    : 'border border-state-warning/35 bg-state-attention text-foreground/85';
}

function statusClass(status: string): string {
  if (status === 'open') return 'border border-state-warning/35 bg-state-attention text-foreground/85';
  if (status === 'acknowledged') return 'bg-muted text-foreground/80';
  return 'bg-muted/70 text-muted-foreground';
}

function AlertBadges({ alert }: { alert: AutomationAlert }) {
  return (
    <>
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${severityClass(alert)}`}>
        {alert.severity === 'critical' ? (
          <ShieldAlert className="size-3" aria-hidden="true" />
        ) : (
          <AlertTriangle className="size-3" aria-hidden="true" />
        )}
        {SEVERITY_LABELS[alert.severity] ?? alert.severity}
      </span>
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusClass(alert.status)}`}>
        {STATUS_LABELS[alert.status] ?? alert.status}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium" title={alert.automationName}>
        {alert.automationName}
      </span>
      <span className="text-[11px] text-muted-foreground tabular-nums">连续失败 {alert.occurrenceCount} 次</span>
    </>
  );
}

function AlertTimes({ alert }: { alert: AutomationAlert }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
      <span>首次 {formatTime(alert.firstSeenAt)}</span>
      <span>最近 {formatTime(alert.lastSeenAt)}</span>
      {alert.acknowledgedAt && <span>确认于 {formatTime(alert.acknowledgedAt)}</span>}
      {alert.resolvedAt && <span>解决于 {formatTime(alert.resolvedAt)}</span>}
      {alert.resolutionNote && <span className="truncate">说明：{alert.resolutionNote}</span>}
    </div>
  );
}

function AlertActions({
  alert,
  disabled,
  resolving,
  onAck,
  onStartResolve,
}: {
  alert: AutomationAlert;
  disabled: boolean;
  resolving: boolean;
  onAck: () => Promise<boolean>;
  onStartResolve: () => void;
}) {
  if (alert.status === 'resolved' || resolving) return null;
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      {alert.status === 'open' && (
        <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => void onAck()}>
          <Check data-icon="inline-start" />
          确认告警
        </Button>
      )}
      <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onStartResolve}>
        <CheckCheck data-icon="inline-start" />
        标记已解决
      </Button>
    </div>
  );
}

function AlertResolveBox({
  alertId,
  note,
  disabled,
  onNote,
  onConfirm,
  onCancel,
}: {
  alertId: string;
  note: string;
  disabled: boolean;
  onNote: (value: string) => void;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <div className="mt-2.5 flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/25 p-2.5">
      <Label htmlFor={`alert-note-${alertId}`}>解决说明（可选）</Label>
      <Input
        id={`alert-note-${alertId}`}
        aria-label="解决说明（可选）"
        value={note}
        maxLength={200}
        placeholder="例如：已修复模型供应商配置"
        onChange={(event) => onNote(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" disabled={disabled} onClick={() => void onConfirm()}>
          确认解决
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={onCancel}>
          取消
        </Button>
      </div>
    </div>
  );
}

function AlertRow({
  alert,
  disabled,
  onAck,
  onResolve,
}: {
  alert: AutomationAlert;
  disabled: boolean;
  onAck: () => Promise<boolean>;
  onResolve: (note?: string) => Promise<boolean>;
}) {
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState('');
  const cancel = () => {
    setResolving(false);
    setNote('');
  };
  const confirm = async () => {
    if (await onResolve(note)) cancel();
  };
  return (
    <li data-testid={`automation-alert-${alert.id}`} className="rounded-xl border border-border/70 bg-card/50 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AlertBadges alert={alert} />
      </div>
      <p className="mt-1.5 break-words text-xs leading-relaxed text-foreground/85">{alert.message}</p>
      <AlertTimes alert={alert} />
      <AlertActions alert={alert} disabled={disabled} resolving={resolving} onAck={onAck} onStartResolve={() => setResolving(true)} />
      {alert.status !== 'resolved' && resolving && (
        <AlertResolveBox alertId={alert.id} note={note} disabled={disabled} onNote={setNote} onConfirm={confirm} onCancel={cancel} />
      )}
    </li>
  );
}

function PolicyForm({
  policy,
  saving,
  onSave,
}: {
  policy: AutomationAlertPolicy;
  saving: boolean;
  onSave: (threshold: number) => Promise<boolean>;
}) {
  const [threshold, setThreshold] = useState(String(policy.criticalThreshold));
  useEffect(() => {
    setThreshold(String(policy.criticalThreshold));
  }, [policy.criticalThreshold]);
  const parsed = Number(threshold);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 20;
  const changed = valid && parsed !== policy.criticalThreshold;
  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-xl border border-border/70 bg-muted/25 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void onSave(parsed);
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="automation-alert-threshold">严重告警阈值（连续失败次数）</Label>
        <Input
          id="automation-alert-threshold"
          aria-label="严重告警阈值"
          type="number"
          min={1}
          max={20}
          step={1}
          value={threshold}
          disabled={saving}
          onChange={(event) => setThreshold(event.target.value)}
          className="w-28"
        />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={saving || !valid || !changed}>
        保存阈值
      </Button>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        同一自动化连续最终失败达到该次数后，未解决告警升级为严重；阈值范围 1–20，当前为 {policy.criticalThreshold} 次。
      </p>
      {!valid && <p className="w-full text-[11px] text-destructive">请输入 1–20 的整数。</p>}
    </form>
  );
}

interface Props {
  alerts: AutomationAlert[];
  counts: AutomationAlertCounts;
  policy: AutomationAlertPolicy;
  busy: string | null;
  error?: string;
  onAck: (id: string) => Promise<boolean>;
  onResolve: (id: string, note?: string) => Promise<boolean>;
  onSavePolicy: (threshold: number) => Promise<boolean>;
}

type AlertFilter = 'active' | 'all' | 'resolved';

function emptyHint(filter: AlertFilter): string {
  if (filter === 'active') return '当前没有未解决的失败告警；自动化最终失败时会在这里聚合，成功后自动恢复。';
  if (filter === 'resolved') return '还没有已解决的告警。';
  return '暂无告警记录。';
}

function FilterTabs({
  filter,
  counts,
  onChange,
}: {
  filter: AlertFilter;
  counts: AutomationAlertCounts;
  onChange: (value: AlertFilter) => void;
}) {
  const tabs: [AlertFilter, string][] = [
    ['active', `未解决 ${counts.active}`],
    ['all', `全部 ${counts.total}`],
    ['resolved', `已解决 ${counts.resolved}`],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      {tabs.map(([value, label]) => (
        <Button
          key={value}
          type="button"
          size="xs"
          variant={filter === value ? 'secondary' : 'ghost'}
          aria-pressed={filter === value}
          onClick={() => onChange(value)}
        >
          {label}
        </Button>
      ))}
      <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
        待处理 {counts.open} · 已确认 {counts.acknowledged}
      </span>
    </div>
  );
}

interface BodyProps extends Omit<Props, 'alerts' | 'counts' | 'policy' | 'onSavePolicy'> {
  alerts: AutomationAlert[];
  counts: AutomationAlertCounts;
  policy: AutomationAlertPolicy;
  filter: AlertFilter;
  onFilterChange: (value: AlertFilter) => void;
  onSavePolicy: (threshold: number) => Promise<boolean>;
}

function AlertsBody({ alerts, counts, policy, busy, error, filter, onFilterChange, onAck, onResolve, onSavePolicy }: BodyProps) {
  const visible = alerts.filter((alert) =>
    filter === 'all' ? true : filter === 'active' ? alert.status !== 'resolved' : alert.status === 'resolved',
  );
  return (
    <div className="flex flex-col gap-3 border-t border-border/60 p-4 sm:p-5">
      {error && <Notice ok={false}>{error}</Notice>}
      <FilterTabs filter={filter} counts={counts} onChange={onFilterChange} />
      <PolicyForm policy={policy} saving={busy === 'alert-policy'} onSave={onSavePolicy} />
      {visible.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3.5 py-4 text-xs text-muted-foreground">{emptyHint(filter)}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {visible.map((alert) => (
            <AlertRow
              key={alert.id}
              alert={alert}
              disabled={busy !== null}
              onAck={() => onAck(alert.id)}
              onResolve={(note) => onResolve(alert.id, note)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export default function AutomationAlertsPanel(props: Props) {
  const { counts, error, open, setOpen, filter, setFilter, ...body } = useAlertsPanelState(props);
  return (
    <details
      data-testid="automation-alerts"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-2xl border border-border/70 bg-card shadow-[var(--shadow-2xs)]"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden sm:px-5">
        <ChevronDown
          className={`size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--motion-fast)] ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
        <span>失败告警</span>
        <span
          data-testid="automation-alerts-summary"
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
            counts.active > 0 ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'
          }`}
        >
          未解决 {counts.active}
        </span>
        <span className="text-xs font-normal text-muted-foreground tabular-nums">
          累计 {counts.total} · 已解决 {counts.resolved}
        </span>
        {error && <span className="ml-auto text-xs font-normal text-destructive">告警加载失败</span>}
      </summary>
      <AlertsBody {...body} counts={counts} error={error} filter={filter} onFilterChange={setFilter} />
    </details>
  );
}

function useAlertsPanelState(props: Props) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<AlertFilter>('active');
  useEffect(() => {
    if (props.counts.active > 0) setOpen(true);
  }, [props.counts.active]);
  return {
    ...props,
    counts: props.counts,
    error: props.error,
    open,
    setOpen,
    filter,
    setFilter,
  };
}
