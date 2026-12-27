import { ChevronRight, Square } from 'lucide-react';
import type { Automation, AutomationOccurrence } from '../../automation-api';
import { DELIVERY_STATE_LABELS } from '../../automation-delivery-view';
import { formatTime, occurrenceView, STATE_LABELS } from '../../automation-view';
import { runLabels, type RunStatus } from '../../run-api';
import { Button } from '../ui/button';

interface DeliveryMetaProps {
  delivery: NonNullable<AutomationOccurrence['delivery']>;
  answer?: string;
}

function DeliveryMeta({ delivery, answer }: DeliveryMetaProps) {
  if (delivery.state === 'pending') return null;
  const tone = delivery.state === 'attention' ? 'text-state-danger' : delivery.state === 'quiet' ? 'text-muted-foreground' : '';
  return (
    <>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        <span className={tone}>{DELIVERY_STATE_LABELS[delivery.state] ?? delivery.state}</span>
        {delivery.reason && (
          <span className="truncate" title={delivery.reason}>
            {delivery.reason}
          </span>
        )}
      </div>
      {delivery.state === 'quiet' && answer && (
        <details className="mt-1 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">静默完成 · 展开结果</summary>
          <p className="mt-1 whitespace-pre-wrap rounded-lg bg-muted/50 px-2 py-1.5 text-foreground/80">{answer.slice(0, 1200)}</p>
        </details>
      )}
    </>
  );
}

interface Props {
  item: Automation;
  history: AutomationOccurrence[];
  busy: string | null;
  onOpenSession: (id: string) => void;
  onStopRun: (occurrence: AutomationOccurrence) => void;
}

const TONE_DOTS = {
  success: 'bg-state-success',
  danger: 'bg-destructive',
  active: 'bg-state-landed',
  muted: 'bg-muted-foreground/50',
} as const;

function HistoryHeadline({ occurrence, view }: { occurrence: AutomationOccurrence; view: ReturnType<typeof occurrenceView> }) {
  return (
    <>
      <span className="font-medium text-foreground/85">{STATE_LABELS[occurrence.state] ?? occurrence.state}</span>
      {(occurrence.attempts ?? 1) > 1 && (
        <span className="text-[11px] text-muted-foreground tabular-nums">第 {occurrence.attempts} 次尝试</span>
      )}
      <span className="text-muted-foreground tabular-nums">{formatTime(occurrence.dueAt)}</span>
      {occurrence.state === 'retrying' && occurrence.nextRetryAt && (
        <span className="text-[11px] text-state-landed tabular-nums">下次重试 {formatTime(occurrence.nextRetryAt)}</span>
      )}
      <span
        className={`min-w-0 flex-1 truncate ${
          occurrence.state === 'failed'
            ? 'text-state-danger'
            : occurrence.state === 'retrying' || occurrence.state === 'queued'
              ? 'text-state-landed'
              : 'text-muted-foreground'
        }`}
      >
        {view.outcome}
      </span>
      {occurrence.run && (
        <span className="text-[11px] text-muted-foreground">{runLabels[occurrence.run.status as RunStatus] ?? occurrence.run.status}</span>
      )}
    </>
  );
}

function HistoryItem({
  item,
  occurrence,
  busy,
  onOpenSession,
  onStopRun,
}: {
  item: Automation;
  occurrence: AutomationOccurrence;
  busy: string | null;
  onOpenSession: (id: string) => void;
  onStopRun: (occurrence: AutomationOccurrence) => void;
}) {
  const view = occurrenceView(occurrence);
  const stopBusy = busy === `${item.id}:${occurrence.runId}`;
  const delivery = occurrence.delivery;
  return (
    <div className="relative flex items-start gap-2.5 pb-2.5 last:pb-0">
      <span className={`relative z-10 mt-1.5 size-2 shrink-0 rounded-full ring-2 ring-card ${TONE_DOTS[view.tone]}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          disabled={!occurrence.run}
          onClick={() => occurrence.run && onOpenSession(occurrence.run.sessionId)}
          className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/40 enabled:hover:text-foreground disabled:cursor-default"
        >
          <HistoryHeadline occurrence={occurrence} view={view} />
        </button>
        {delivery && <DeliveryMeta delivery={delivery} answer={occurrence.run?.answer} />}
      </div>
      {view.running && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="h-6 px-2 text-muted-foreground hover:text-foreground"
          disabled={stopBusy}
          onClick={() => onStopRun(occurrence)}
          aria-label="停止本次"
        >
          <Square className="size-3" aria-hidden="true" />
          <span className="hidden sm:inline">停止本次</span>
        </Button>
      )}
    </div>
  );
}

export default function AutomationHistory({ item, history, busy, onOpenSession, onStopRun }: Props) {
  if (history.length === 0) return null;
  return (
    <details className="group mt-3 lg:pl-[124px]" data-testid={`automation-history-${item.id}`}>
      <summary className="flex w-full cursor-pointer list-none items-center gap-1.5 rounded-md py-0.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-3.5 shrink-0 transition-transform duration-[var(--motion-fast)] group-open:rotate-90"
          aria-hidden="true"
        />
        执行履历 · {history.length} 次
      </summary>
      <div className="relative mt-2 flex flex-col gap-0 pl-1">
        <span className="absolute top-2 bottom-2 left-[5px] w-px bg-border/70" aria-hidden="true" />
        {history.slice(0, 8).map((occurrence) => (
          <HistoryItem
            key={occurrence.id}
            item={item}
            occurrence={occurrence}
            busy={busy}
            onOpenSession={onOpenSession}
            onStopRun={onStopRun}
          />
        ))}
      </div>
    </details>
  );
}
