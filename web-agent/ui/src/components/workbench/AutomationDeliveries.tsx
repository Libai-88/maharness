import { BellRing, Check, ChevronRight } from 'lucide-react';
import type { AutomationDeliveryViewWire } from '../../generated/contracts';
import { DELIVERY_STATE_LABELS } from '../../automation-delivery-view';
import { Button } from '../ui/button';

interface Props {
  items: AutomationDeliveryViewWire[];
  busy: string | null;
  onOpenSession: (id: string) => void;
  onRead: (item: AutomationDeliveryViewWire) => void;
}

function DeliveryItem({
  item,
  busy,
  onOpenSession,
  onRead,
}: {
  item: AutomationDeliveryViewWire;
  busy: string | null;
  onOpenSession: (id: string) => void;
  onRead: (item: AutomationDeliveryViewWire) => void;
}) {
  const sessionId = item.sessionId;
  const tone = item.state === 'attention' ? 'text-state-danger' : 'text-foreground';
  return (
    <li className="flex items-start gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={`text-xs font-medium ${tone}`}>{DELIVERY_STATE_LABELS[item.state] ?? item.state}</span>
          <span className="truncate text-xs text-muted-foreground">{item.automationName}</span>
        </div>
        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.answerPreview ?? item.reason ?? '运行结果待查看'}</p>
        {item.reason && item.answerPreview && (
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground/80" title={item.reason}>
            {item.reason}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {sessionId && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => onOpenSession(sessionId)}
          >
            查看
            <ChevronRight data-icon="inline-end" />
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={busy === item.id}
          onClick={() => onRead(item)}
          aria-label="标为已读"
        >
          <Check className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}

export default function AutomationDeliveries({ items, busy, onOpenSession, onRead }: Props) {
  if (!items.length) return null;
  const attention = items.filter((item) => item.state === 'attention').length;
  return (
    <section
      data-testid="workbench-deliveries"
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)] md:px-5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-[10px] font-medium tracking-[0.2em] text-muted-foreground">
            <BellRing className="size-3" aria-hidden="true" />
            自动化回执
          </p>
          <p className="mt-1 text-xs text-muted-foreground">需要你看一眼的运行结果，静默完成不会出现在这里。</p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
            attention ? 'bg-state-attention text-foreground/85' : 'bg-muted text-muted-foreground'
          }`}
        >
          未读 {items.length}
        </span>
      </div>
      <ul className="mt-3 divide-y divide-border/60">
        {items.slice(0, 4).map((item) => (
          <DeliveryItem key={item.id} item={item} busy={busy} onOpenSession={onOpenSession} onRead={onRead} />
        ))}
      </ul>
    </section>
  );
}
