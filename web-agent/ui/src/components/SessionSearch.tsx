import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { searchSessions, type SessionSearchHit } from '../session-search-api';

function useSessionSearch(term: string): { hits: SessionSearchHit[]; loading: boolean } {
  const [hits, setHits] = useState<SessionSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const query = term.trim();
    if (Array.from(query).length < 2) {
      setHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchSessions(query)
        .then((rows) => {
          if (!cancelled) setHits(rows);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term]);
  return { hits, loading };
}

function SearchResults({ hits, loading, onPick }: { hits: SessionSearchHit[]; loading: boolean; onPick: (id: string) => void }) {
  return (
    <div
      id="session-search-results"
      role="listbox"
      aria-label="会话搜索结果"
      className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
    >
      {loading ? (
        <div className="px-3 py-2.5 text-xs text-muted-foreground">搜索中…</div>
      ) : hits.length === 0 ? (
        <div className="px-3 py-2.5 text-xs text-muted-foreground">没有匹配的会话</div>
      ) : (
        hits.map((hit) => (
          <button
            key={`${hit.sessionId}-${hit.messageId ?? 'title'}`}
            type="button"
            role="option"
            aria-selected={false}
            className="block w-full border-b border-border/60 px-3 py-2.5 text-left last:border-b-0 hover:bg-sidebar-accent focus-visible:bg-sidebar-accent focus-visible:outline-none"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(hit.sessionId)}
          >
            <span className="block truncate text-[13px] font-medium">{hit.session.title || '新会话'}</span>
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{hit.snippet}</span>
          </button>
        ))
      )}
    </div>
  );
}

/** 侧栏会话全文搜索；搜索范围由服务端按租户隔离，选择结果沿用现有会话切换流程。 */
export default function SessionSearch({ onSelect }: { onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const { hits, loading } = useSessionSearch(query);
  const ready = Array.from(query.trim()).length >= 2;
  const pick = (id: string) => {
    onSelect(id);
    setQuery('');
    setOpen(false);
  };
  return (
    <search className="relative mx-3 mb-2">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            setQuery('');
          }
        }}
        placeholder="搜索会话内容"
        aria-label="搜索会话内容"
        aria-expanded={open && ready}
        aria-controls="session-search-results"
        className="h-8 rounded-lg bg-sidebar-accent/70 pr-7 pl-8 text-xs shadow-none"
      />
      {query && (
        <button
          type="button"
          aria-label="清除搜索"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setQuery('');
            setOpen(false);
          }}
        >
          <X className="size-3.5" />
        </button>
      )}
      {open && ready && <SearchResults hits={hits} loading={loading} onPick={pick} />}
    </search>
  );
}
