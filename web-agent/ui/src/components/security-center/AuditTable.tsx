import type { AuditEvent, AuditPage } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatTime } from './format';

function outcomeStyle(outcome: AuditEvent['outcome']): string {
  if (outcome === 'denied') return 'border-destructive/40 text-destructive';
  if (outcome === 'granted') return 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400';
  return 'border-border text-muted-foreground';
}

function AuditRow({ event }: { event: AuditEvent }) {
  return (
    <tr className="border-t border-border/60 align-top">
      <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{formatTime(event.occurredAt)}</td>
      <td className="px-3 py-2">
        <Badge variant="outline" className={outcomeStyle(event.outcome)}>
          {event.outcome}
        </Badge>
      </td>
      <td className="px-3 py-2 font-mono text-muted-foreground">{event.subject}</td>
      <td className="px-3 py-2 font-mono break-all">{event.capability}</td>
      <td className="px-3 py-2 font-mono break-all">{event.object}</td>
      <td className="max-w-56 px-3 py-2 break-words text-muted-foreground">{event.reason || '—'}</td>
    </tr>
  );
}

function Pagination({ page, loading, onPage }: { page: AuditPage | null; loading: boolean; onPage: (offset: number) => void }) {
  const limit = page?.limit ?? 25;
  const offset = page?.offset ?? 0;
  const total = page?.total ?? 0;
  const current = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>
        共 {total} 条 · 第 {current} / {totalPages} 页
      </span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={loading || offset <= 0} onClick={() => onPage(Math.max(0, offset - limit))}>
          上一页
        </Button>
        <Button size="sm" variant="outline" disabled={loading || offset + limit >= total} onClick={() => onPage(offset + limit)}>
          下一页
        </Button>
      </div>
    </div>
  );
}

export default function AuditTable({
  page,
  loading,
  onPage,
}: {
  page: AuditPage | null;
  loading: boolean;
  onPage: (offset: number) => void;
}) {
  const events = page?.events ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full min-w-[760px] text-left text-xs">
          <caption className="sr-only">授权审计记录</caption>
          <thead className="bg-secondary/40 text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                时间
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                结果
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                主体
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                能力
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                对象
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                原因 / 摘要
              </th>
            </tr>
          </thead>
          <tbody>
            {events.length ? (
              events.map((event) => <AuditRow key={event.id} event={event} />)
            ) : (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                  {loading ? '正在读取授权审计…' : '暂无符合条件的授权审计记录。'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Pagination page={page} loading={loading} onPage={onPage} />
    </div>
  );
}
