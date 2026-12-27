import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Archive, ChevronDown, ChevronRight, History, RefreshCw, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fetchCardHistory, CARD_STATUS_LABEL, wave54Api, type CardHistoryResponse, type HistoryCard } from '../../utils/wave54-api';

const KIND_LABEL: Record<string, string> = { question: '提问', secret: '密钥', approval: '审批' };
type QueryState = { q: string; kind: string; status: string };

function HistoryFilters({ onSearch }: { onSearch: (q: string, kind: string, status: string) => void }) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('all');
  const [status, setStatus] = useState('all');
  const selectCls = 'h-9 rounded-md border border-input bg-background px-2 text-xs';
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="card-history-filters">
      <div className="relative min-w-[160px] flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSearch(q, kind, status);
          }}
          placeholder="搜索标题或说明…"
          className="pl-8"
          data-testid="card-history-search"
        />
      </div>
      <select
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        aria-label="卡片类型"
        data-testid="card-history-kind"
        className={selectCls}
      >
        <option value="all">全部类型</option>
        <option value="question">提问</option>
        <option value="secret">密钥</option>
        <option value="approval">审批</option>
      </select>
      <select
        value={status}
        onChange={(e) => setStatus(e.target.value)}
        aria-label="卡片状态"
        data-testid="card-history-status"
        className={selectCls}
      >
        <option value="all">全部状态</option>
        <option value="pending">待处理</option>
        <option value="resolved">已完结</option>
        <option value="expired">已过期</option>
        <option value="failed">失败</option>
      </select>
      <Button size="sm" onClick={() => onSearch(q, kind, status)} data-testid="card-history-submit">
        查询
      </Button>
    </div>
  );
}

function HistoryToolbar(props: {
  loading: boolean;
  days: number;
  onDays: (n: number) => void;
  onRefresh: () => void;
  onExpire: () => void;
  onPrune: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Button size="sm" variant="outline" onClick={props.onRefresh} disabled={props.loading} data-testid="card-history-refresh">
        <RefreshCw className={`mr-1 size-3.5 ${props.loading ? 'animate-spin' : ''}`} />
        刷新
      </Button>
      <Button size="sm" variant="outline" onClick={props.onExpire} data-testid="card-history-expire">
        清理超时待处理
      </Button>
      <div className="ml-auto flex items-center gap-1.5">
        <Input
          type="number"
          min={0}
          max={3650}
          value={props.days}
          onChange={(e) => props.onDays(Math.max(0, Number(e.target.value) || 0))}
          className="h-8 w-20 text-xs"
          aria-label="清理天数阈值"
          data-testid="card-history-prune-days"
        />
        <Button size="sm" variant="outline" onClick={props.onPrune} data-testid="card-history-prune">
          <Archive className="mr-1 size-3.5" />
          清理旧终态
        </Button>
      </div>
    </div>
  );
}

function HistoryList(props: { cards: HistoryCard[] | undefined; hasMore: boolean; loading: boolean; onMore: () => void }) {
  return (
    <>
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60" data-testid="card-history-list">
        {props.cards?.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-xs"
            data-testid={`card-history-item-${c.id}`}
          >
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">
                <span className="mr-1.5 text-muted-foreground">[{KIND_LABEL[c.kind] ?? c.kind}]</span>
                {c.title}
              </p>
              {c.body && <p className="line-clamp-1 text-muted-foreground">{c.body}</p>}
              <p className="text-[11px] text-muted-foreground">{new Date(c.createdAt).toLocaleString()}</p>
            </div>
            <Badge
              variant={c.status === 'pending' ? 'default' : 'outline'}
              className="font-normal"
              data-testid={`card-history-status-${c.id}`}
            >
              {CARD_STATUS_LABEL[c.status] ?? c.status}
            </Badge>
          </li>
        ))}
        {props.cards && props.cards.length === 0 && (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground">没有匹配的卡片记录</li>
        )}
      </ul>
      {props.hasMore && (
        <Button
          size="sm"
          variant="ghost"
          className="w-full"
          disabled={props.loading}
          onClick={props.onMore}
          data-testid="card-history-more"
        >
          加载更多
        </Button>
      )}
    </>
  );
}

function useCardHistoryActions(setData: (fn: (prev: CardHistoryResponse | null) => CardHistoryResponse | null) => void) {
  return {
    handleExpire: async (reload: () => void) => {
      try {
        const r = await wave54Api.expireCards();
        toast.success(`已过期标记 ${r.expired} 条超时卡片`);
        reload();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '过期清理失败');
      }
    },
    handlePrune: async (days: number, reload: () => void) => {
      if (!window.confirm(`确认清理 ${days} 天前的已完结卡片？待处理卡片不会被删除。`)) return;
      try {
        const r = await wave54Api.pruneCards(days);
        toast.success(`已清理 ${r.pruned} 条历史卡片`);
        setData((prev) => prev);
        reload();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '清理失败');
      }
    },
  };
}

function HistoryBody() {
  const [data, setData] = useState<CardHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState<QueryState>({ q: '', kind: 'all', status: 'all' });
  const [days, setDays] = useState(30);

  const load = useCallback(async (q: QueryState, before: number | null = null, append = false) => {
    setLoading(true);
    try {
      const next = await fetchCardHistory({ ...q, before, limit: 30 });
      setData((prev) => (append && prev ? { ...next, cards: [...prev.cards, ...next.cards] } : next));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载卡片历史失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(query);
  }, [load, query]);

  const actions = useCardHistoryActions(setData);
  const onSearch = (q: string, kind: string, status: string) => setQuery({ q, kind, status });
  return (
    <div className="mt-3 space-y-3">
      <HistoryFilters onSearch={onSearch} />
      <HistoryToolbar
        loading={loading}
        days={days}
        onDays={setDays}
        onRefresh={() => void load(query)}
        onExpire={() => void actions.handleExpire(() => void load(query))}
        onPrune={() => void actions.handlePrune(days, () => void load(query))}
      />
      <HistoryList
        cards={data?.cards}
        hasMore={Boolean(data?.nextBefore)}
        loading={loading}
        onMore={() => void load(query, data?.nextBefore ?? null, true)}
      />
    </div>
  );
}

export default function CardHistoryCenter() {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    if (!open) return;
    void fetchCardHistory({ limit: 1 })
      .then((r) => setSummary(r.statusCounts))
      .catch(() => {});
  }, [open]);

  return (
    <section
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]"
      data-testid="card-history-center"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-semibold"
          aria-expanded={open}
          data-testid="card-history-toggle"
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          <History className="size-3.5 text-muted-foreground" />
          卡片历史中心
        </button>
        {summary && (
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant="secondary" className="font-normal">
              待处理 {summary.pending ?? 0}
            </Badge>
          </div>
        )}
      </div>
      {open && <HistoryBody />}
    </section>
  );
}
