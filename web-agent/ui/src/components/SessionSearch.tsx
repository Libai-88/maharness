import { useEffect, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { searchSessions, type SessionSearchHit } from '../session-search-api';

const optionId = (index: number) => `session-search-option-${index}`;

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

function useSearchController(onSelect: (hit: SessionSearchHit) => void) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const { hits, loading } = useSessionSearch(query);
  const ready = Array.from(query.trim()).length >= 2;
  useEffect(() => {
    setActiveIndex(-1);
  }, [query, hits]);
  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };
  const pick = (hit: SessionSearchHit) => {
    onSelect(hit);
    setQuery('');
    close();
  };
  const clear = () => {
    setQuery('');
    close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (!hits.length) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((previous) => (previous < 0 ? 0 : Math.min(hits.length - 1, previous + 1)));
    } else if (event.key === 'ArrowUp') {
      if (!hits.length) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((previous) => (previous <= 0 ? hits.length - 1 : previous - 1));
    } else if (event.key === 'Enter') {
      if (!open || !ready || loading || activeIndex < 0) return;
      const hit = hits[activeIndex];
      if (hit) {
        event.preventDefault();
        pick(hit);
      }
    } else if (event.key === 'Escape') {
      setQuery('');
      close();
    }
  };
  return { query, setQuery, open, setOpen, activeIndex, setActiveIndex, hits, loading, ready, pick, clear, close, onKeyDown };
}

function SearchResults({
  hits,
  loading,
  activeIndex,
  onPick,
  onHover,
}: {
  hits: SessionSearchHit[];
  loading: boolean;
  activeIndex: number;
  onPick: (hit: SessionSearchHit) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div
      id="session-search-results"
      role="listbox"
      aria-label="会话搜索结果"
      className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
    >
      {loading ? (
        <div role="status" aria-live="polite" className="px-3 py-2.5 text-xs text-muted-foreground">
          搜索中…
        </div>
      ) : hits.length === 0 ? (
        <div className="px-3 py-2.5 text-xs text-muted-foreground">没有匹配的会话</div>
      ) : (
        hits.map((hit, index) => (
          <button
            key={`${hit.sessionId}-${hit.messageId ?? 'title'}`}
            id={optionId(index)}
            type="button"
            role="option"
            aria-selected={activeIndex === index}
            className={cn(
              'block w-full border-b border-border/60 px-3 py-2.5 text-left last:border-b-0 hover:bg-sidebar-accent focus-visible:bg-sidebar-accent focus-visible:outline-none',
              activeIndex === index && 'bg-sidebar-accent',
            )}
            onMouseEnter={() => onHover(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(hit)}
          >
            <span className="block truncate text-[13px] font-medium">{hit.session.title || '新会话'}</span>
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{hit.snippet}</span>
          </button>
        ))
      )}
    </div>
  );
}

function closeIfOutside(event: FocusEvent<HTMLElement>, close: () => void) {
  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close();
}

/** 侧栏会话全文搜索；搜索范围由服务端按租户隔离，选择结果沿用现有会话切换流程。 */
export default function SessionSearch({ onSelect }: { onSelect: (hit: SessionSearchHit) => void }) {
  const search = useSearchController(onSelect);
  return (
    <search className="relative mx-3 mb-2" onBlur={(event) => closeIfOutside(event, search.close)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={search.query}
        onChange={(event) => search.setQuery(event.target.value)}
        onFocus={() => search.setOpen(true)}
        onKeyDown={search.onKeyDown}
        placeholder="搜索会话内容"
        aria-label="搜索会话内容"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={search.open && search.ready}
        aria-controls="session-search-results"
        aria-activedescendant={search.open && search.activeIndex >= 0 ? optionId(search.activeIndex) : undefined}
        className="h-8 rounded-lg bg-sidebar-accent/70 pr-7 pl-8 text-xs shadow-none"
      />
      {search.query && (
        <button
          type="button"
          aria-label="清除搜索"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          onClick={search.clear}
        >
          <X className="size-3.5" />
        </button>
      )}
      {search.open && search.ready && (
        <SearchResults
          hits={search.hits}
          loading={search.loading}
          activeIndex={search.activeIndex}
          onPick={search.pick}
          onHover={search.setActiveIndex}
        />
      )}
    </search>
  );
}
