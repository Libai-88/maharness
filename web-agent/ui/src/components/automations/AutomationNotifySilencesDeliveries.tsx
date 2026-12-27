import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DELIVERY_STATE_LABEL, notifyApi, type NotifyDelivery, type NotifySilence } from '../../utils/wave55-api';

function badgeVariant(state: NotifyDelivery['state']): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (state === 'delivered') return 'default';
  if (state === 'degraded' || state === 'suppressed') return 'destructive';
  return state === 'retrying' || state === 'quiet_held' ? 'secondary' : 'outline';
}

function silenceLabel(status: NotifySilence['status']): string {
  if (status === 'active') return '生效中';
  return status === 'pending' ? '未开始' : '已过期';
}

function buildSilencePayload(comment: string, automationId: string, hours: string): Record<string, unknown> {
  const now = Date.now();
  const matchers = automationId.trim()
    ? [{ field: 'automationId', op: 'eq', value: automationId.trim() }]
    : [{ field: 'severity', op: 'neq', value: '__never__' }];
  return { comment: comment.trim(), startsAt: now - 60_000, endsAt: now + Math.max(0.1, Number(hours) || 1) * 3_600_000, matchers };
}

export function NotifySilencesSection({ silences, onChanged }: { silences: NotifySilence[]; onChanged: () => Promise<void> }) {
  const [comment, setComment] = useState('');
  const [automationId, setAutomationId] = useState('');
  const [hours, setHours] = useState('2');
  const add = async () => {
    try {
      await notifyApi.addSilence(buildSilencePayload(comment, automationId, hours));
      setComment('');
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="flex flex-col gap-2.5" data-testid="notify-silences-section">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Input
          className="w-40"
          placeholder="自动化 ID（留空全部）"
          value={automationId}
          onChange={(e) => setAutomationId(e.target.value)}
        />
        <Input
          className="w-32"
          placeholder="静默原因"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          data-testid="notify-silence-comment"
        />
        <Input className="w-20" type="number" value={hours} onChange={(e) => setHours(e.target.value)} aria-label="静默小时数" />
        <span className="text-muted-foreground">小时</span>
        <Button size="sm" variant="outline" disabled={!comment.trim()} onClick={() => void add()} data-testid="notify-silence-add">
          新增静默
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {silences.map((s) => (
          <div key={s.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1 text-xs">
            <Badge variant={s.status === 'active' ? 'destructive' : 'outline'}>{silenceLabel(s.status)}</Badge>
            <span>{s.comment}</span>
            <button
              type="button"
              className="text-muted-foreground underline"
              onClick={() => void notifyApi.deleteSilence(s.id).then(onChanged)}
            >
              删除
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function DeliveryRow({ delivery: d, onRetry }: { delivery: NotifyDelivery; onRetry: (id: string) => void }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs"
      data-testid={`notify-delivery-${d.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={badgeVariant(d.state)}>{DELIVERY_STATE_LABEL[d.state] ?? d.state}</Badge>
        <span className="font-medium">{d.channelName}</span>
        <span className="text-muted-foreground">
          尝试 {d.attempts} 次 · {d.title}
        </span>
        {d.lastError ? <span className="text-destructive">{d.lastError}</span> : null}
      </div>
      {d.state === 'degraded' || d.state === 'retrying' ? (
        <Button size="sm" variant="outline" onClick={() => onRetry(d.id)} data-testid={`notify-retry-${d.id}`}>
          立即重发
        </Button>
      ) : null}
    </div>
  );
}

export function NotifyDeliveriesSection({ deliveries, onChanged }: { deliveries: NotifyDelivery[]; onChanged: () => Promise<void> }) {
  const retry = async (id: string) => {
    try {
      await notifyApi.retryDelivery(id);
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="flex flex-col gap-2" data-testid="notify-deliveries-section">
      {!deliveries.length ? (
        <p className="text-xs text-muted-foreground">暂无投递记录。外部发送失败将自动指数退避并在多次失败后降级到本地告警中心。</p>
      ) : null}
      {deliveries.slice(0, 30).map((d) => (
        <DeliveryRow key={d.id} delivery={d} onRetry={(id) => void retry(id)} />
      ))}
    </section>
  );
}
