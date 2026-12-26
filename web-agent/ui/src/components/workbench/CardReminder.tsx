import { ClockAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { WorkbenchCardItemWire, WorkbenchCardsWire } from '../../generated/contracts';
import { formatWhen } from '../coding/coding-format';

interface Props {
  cards?: WorkbenchCardsWire;
  onChat: () => void;
  onCoding: () => void;
  onSession: (id: string) => void;
}

const KIND_LABEL: Record<string, string> = { question: '提问', secret: '密钥', approval: '审批' };

function targetOf(item: WorkbenchCardItemWire, props: Props): () => void {
  if (item.codingSessionId) return props.onCoding;
  if (item.sessionId) return () => props.onSession(item.sessionId!);
  return props.onChat;
}

export default function CardReminder(props: Props) {
  const cards = props.cards;
  if (!cards || !cards.items.length) return null;
  return (
    <section
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]"
      data-testid="workbench-card-reminder"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold">
          <ClockAlert className="size-3.5 text-muted-foreground" />
          待处理卡片
        </p>
        <div className="flex items-center gap-1">
          {cards.pending > 0 && (
            <Badge variant="secondary" className="font-normal">
              {cards.pending} 待确认
            </Badge>
          )}
          {cards.expired > 0 && (
            <Badge variant="destructive" className="font-normal">
              {cards.expired} 已过期
            </Badge>
          )}
        </div>
      </div>
      <ul className="mt-2 flex flex-col gap-1.5">
        {cards.items.slice(0, 5).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              data-testid={`workbench-card-${item.id}`}
              onClick={targetOf(item, props)}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-muted/60"
            >
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">{item.title}</span>
                <span className="mt-0.5 block text-[10px] text-muted-foreground">
                  {KIND_LABEL[item.kind] ?? item.kind} · {formatWhen(item.createdAt)}
                </span>
              </span>
              <Badge variant={item.status === 'expired' ? 'destructive' : 'secondary'} className="shrink-0 font-normal">
                {item.status === 'expired' ? '已过期' : '待处理'}
              </Badge>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
