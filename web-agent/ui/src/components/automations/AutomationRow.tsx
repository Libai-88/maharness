import type { Automation, AutomationOccurrence } from '../../automation-api';
import { deliveryPolicyLabel } from '../../automation-delivery-view';
import { retryPolicySummary } from '../../automation-resilience-view';
import { lastRunView, nextRunHint, triggerSummary } from '../../automation-view';
import AutomationActions from './AutomationActions';
import AutomationHistory from './AutomationHistory';
import AutomationRiskHint from './AutomationRiskHint';
import AutomationStatePill, { TriggerGlyph } from './AutomationStatePill';
import AutomationTimeBlock from './AutomationTimeBlock';

interface Props {
  item: Automation;
  history: AutomationOccurrence[];
  editing: boolean;
  busy: string | null;
  onConfirm: () => void;
  onRun: () => void;
  onPause: () => void;
  onResume: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onOpenSession: (id: string) => void;
  onStopRun: (occurrence: AutomationOccurrence) => void;
}

function PendingRail({ pending, editing }: { pending: boolean; editing: boolean }) {
  if (editing) return <span className="absolute inset-y-0 left-0 w-[3px] bg-state-landed" aria-hidden="true" />;
  if (!pending) return null;
  return (
    <span
      className="absolute inset-y-0 left-0 w-[3px]"
      style={{
        backgroundImage:
          'repeating-linear-gradient(to bottom, color-mix(in oklab, var(--state-warning) 65%, transparent) 0 5px, transparent 5px 9px)',
      }}
      aria-hidden="true"
    />
  );
}

function RowBody({ item, editing, history }: Pick<Props, 'item' | 'editing' | 'history'>) {
  const last = lastRunView(history);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="min-w-0 max-w-full truncate text-sm font-semibold tracking-[-0.01em] sm:text-[15px]" title={item.name}>
          {item.name}
        </h3>
        <AutomationStatePill item={item} />
        {editing && (
          <span className="rounded-full border border-state-landed/40 bg-card px-2 py-0.5 text-[10px] font-medium text-foreground/80">
            正在修改
          </span>
        )}
      </div>
      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground sm:text-[13px]">{item.prompt}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex min-w-0 max-w-full items-center gap-1.5" title={triggerSummary(item.trigger)}>
          <TriggerGlyph trigger={item.trigger} />
          <span className="truncate">{triggerSummary(item.trigger)}</span>
        </span>
        <span className="shrink-0 tabular-nums">{nextRunHint(item)}</span>
        <span className={`shrink-0 tabular-nums ${last.tone === 'danger' ? 'text-state-danger' : ''}`}>{last.label}</span>
        <span className="shrink-0">{deliveryPolicyLabel(item.deliveryPolicy)}</span>
        <span className="shrink-0" title={retryPolicySummary(item)}>
          {retryPolicySummary(item)}
        </span>
        <span className="shrink-0">{item.overlapPolicy === 'queue' ? '并发：排队一次' : '并发：跳过'}</span>
      </div>
      {last.error && (
        <p
          className={`mt-1.5 truncate text-[11px] ${last.tone === 'danger' ? 'text-state-danger' : 'text-muted-foreground'}`}
          title={last.error}
        >
          {last.error}
        </p>
      )}
      {item.riskHint && (item.approval === 'pending' || item.riskHint.level === 'high' || item.riskHint.level === 'unknown') && (
        <AutomationRiskHint hint={item.riskHint} pending={item.approval === 'pending'} />
      )}
    </div>
  );
}

export default function AutomationRow(props: Props) {
  const { item, history, editing, busy, onOpenSession, onStopRun } = props;
  const pending = item.approval === 'pending';
  const rowBusy = busy === item.id;
  const historyBusy = busy?.startsWith(`${item.id}:`) ? busy : null;
  return (
    <li
      data-testid="automation-row"
      data-automation-id={item.id}
      data-state={pending ? 'pending' : item.state}
      className={`relative border-b border-border/60 bg-card/40 px-4 py-4 last:border-b-0 sm:px-5 ${editing || pending ? 'bg-[var(--page-wash-gold)]' : ''}`}
    >
      <PendingRail pending={pending} editing={editing} />
      <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[108px_minmax(0,1fr)] sm:gap-x-4 lg:grid-cols-[108px_minmax(0,1fr)_auto]">
        <AutomationTimeBlock trigger={item.trigger} />
        <RowBody item={item} editing={editing} history={history} />
        <div className="col-start-2 mt-3 flex lg:col-start-3 lg:row-start-1 lg:mt-0">
          <AutomationActions
            item={item}
            busy={rowBusy}
            onConfirm={props.onConfirm}
            onRun={props.onRun}
            onPause={props.onPause}
            onResume={props.onResume}
            onEdit={props.onEdit}
            onCancel={props.onCancel}
          />
        </div>
      </div>
      <AutomationHistory item={item} history={history} busy={historyBusy} onOpenSession={onOpenSession} onStopRun={onStopRun} />
    </li>
  );
}
