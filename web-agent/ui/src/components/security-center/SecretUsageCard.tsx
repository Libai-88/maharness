import { useEffect, useState } from 'react';
import { KeyRound, RefreshCw, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { wave54Api, type SecretUsageEvent } from '../../utils/wave54-api';
import { formatTime } from './format';

function contextLabel(reason?: string): string {
  if (!reason) return '直接取用';
  if (!reason.startsWith('{')) return reason;
  try {
    const obj = JSON.parse(reason) as Record<string, string>;
    const parts = [obj.codingSessionId && `编码 ${obj.codingSessionId}`, obj.sessionId && `会话 ${obj.sessionId}`].filter(Boolean);
    return parts.length ? parts.join(' · ') : '上下文记录';
  } catch {
    return reason;
  }
}

function UsageFilters(props: {
  secretRef: string;
  cardId: string;
  codingSessionId: string;
  loading: boolean;
  onRef: (v: string) => void;
  onCard: (v: string) => void;
  onCoding: (v: string) => void;
  onSearch: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        placeholder="密钥引用（如 github.token）"
        value={props.secretRef}
        onChange={(e) => props.onRef(e.target.value)}
        className="h-9 w-48 text-xs"
        data-testid="secret-usage-ref"
      />
      <Input
        placeholder="卡片 ID（可选）"
        value={props.cardId}
        onChange={(e) => props.onCard(e.target.value)}
        className="h-9 w-36 text-xs"
        data-testid="secret-usage-card-id"
      />
      <Input
        placeholder="编码会话 ID（可选）"
        value={props.codingSessionId}
        onChange={(e) => props.onCoding(e.target.value)}
        className="h-9 w-44 text-xs"
        data-testid="secret-usage-coding"
      />
      <Button size="sm" onClick={props.onSearch} disabled={props.loading} data-testid="secret-usage-search">
        <Search className="mr-1 size-3.5" />
        查询
      </Button>
      <Button size="sm" variant="ghost" onClick={props.onSearch} disabled={props.loading} aria-label="刷新密钥使用记录">
        <RefreshCw className={`size-3.5 ${props.loading ? 'animate-spin' : ''}`} />
      </Button>
    </div>
  );
}

function UsageTable({ events }: { events: SecretUsageEvent[] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-xs" data-testid="secret-usage-table">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">时间</th>
            <th className="px-3 py-2 font-medium">密钥引用</th>
            <th className="px-3 py-2 font-medium">使用场景</th>
            <th className="px-3 py-2 font-medium">关联上下文</th>
          </tr>
        </thead>
        <tbody>
          {events.map((ev) => (
            <tr key={ev.id} className="border-t" data-testid={`secret-usage-row-${ev.id}`}>
              <td className="px-3 py-2 whitespace-nowrap">{ev.occurredAt ? formatTime(ev.occurredAt) : '-'}</td>
              <td className="px-3 py-2 font-mono text-[11px]">{(ev.object ?? '').replace(/^vault:/, '')}</td>
              <td className="px-3 py-2">
                <Badge variant="secondary" className="font-normal">
                  {ev.subject || 'internal'}
                </Badge>
              </td>
              <td className="px-3 py-2 text-muted-foreground">{contextLabel(ev.reason)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useSecretUsage() {
  const [secretRef, setSecretRef] = useState('');
  const [cardId, setCardId] = useState('');
  const [codingSessionId, setCodingSessionId] = useState('');
  const [events, setEvents] = useState<SecretUsageEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [queried, setQueried] = useState(false);

  const run = async (filter: { secretRef: string; cardId: string; codingSessionId: string }) => {
    setLoading(true);
    try {
      const res = await wave54Api.secretUsage(filter);
      setEvents(res.events ?? []);
    } catch {
      setEvents([]);
    } finally {
      setLoading(false);
      setQueried(true);
    }
  };

  useEffect(() => {
    void run({ secretRef: '', cardId: '', codingSessionId: '' });
  }, []);

  return {
    secretRef,
    setSecretRef,
    cardId,
    setCardId,
    codingSessionId,
    setCodingSessionId,
    events,
    loading,
    queried,
    load: () => void run({ secretRef, cardId, codingSessionId }),
  };
}

export default function SecretUsageCard() {
  const u = useSecretUsage();
  return (
    <Card data-testid="secret-usage-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-primary" />
          密钥使用追溯
        </CardTitle>
        <CardDescription>
          记录 Vault 密钥每次被内部业务解密取用的引用与时间（绝不记录密钥明文），支持按引用、卡片或编码会话过滤。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <UsageFilters
          secretRef={u.secretRef}
          cardId={u.cardId}
          codingSessionId={u.codingSessionId}
          loading={u.loading}
          onRef={u.setSecretRef}
          onCard={u.setCardId}
          onCoding={u.setCodingSessionId}
          onSearch={u.load}
        />
        {u.queried && u.events.length === 0 && (
          <p className="py-4 text-center text-xs text-muted-foreground" data-testid="secret-usage-empty">
            暂无匹配的密钥使用审计记录（内部推送 / PR 创建 / PR 状态同步使用后会自动记录）。
          </p>
        )}
        {u.events.length > 0 && <UsageTable events={u.events} />}
      </CardContent>
    </Card>
  );
}
