import { useEffect, useState, type Dispatch, type FocusEvent, type KeyboardEvent, type SetStateAction } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { workspaceLabel } from '../workspace-label';
import type { WorkspaceInfo } from '../workspace-types';
import { searchSessions, type SessionSearchHit } from '../session-search-api';

const optionId = (index: number) => `session-search-option-${index}`;

function useSessionSearch(term: string, workspaceId?: string): { hits: SessionSearchHit[]; loading: boolean } {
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
      searchSessions(query, { workspaceId, includeArchived: true })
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
  }, [term, workspaceId]);
  return { hits, loading };
}

function useSearchScope(projectId: string | undefined, projects: WorkspaceInfo[]) {
  const currentProjectId = projectId && projectId !== 'all' ? projectId : undefined;
  const [scope, setScope] = useState<'project' | 'all'>(currentProjectId ? 'project' : 'all');
  useEffect(() => {
    setScope(currentProjectId ? 'project' : 'all');
  }, [currentProjectId]);
  const project = projects.find((item) => item.id === currentProjectId);
  return {
    scope,
    workspaceId: scope === 'project' ? currentProjectId : undefined,
    projectLabel: project ? workspaceLabel(project) : undefined,
    canToggle: !!currentProjectId,
    toggle: () => setScope((value) => (value === 'project' ? 'all' : 'project')),
  };
}

function searchKeyDown({
  hits,
  open,
  ready,
  loading,
  activeIndex,
  setOpen,
  setActiveIndex,
  setQuery,
  pick,
  close,
}: {
  hits: SessionSearchHit[];
  open: boolean;
  ready: boolean;
  loading: boolean;
  activeIndex: number;
  setOpen: Dispatch<SetStateAction<boolean>>;
  setActiveIndex: Dispatch<SetStateAction<number>>;
  setQuery: Dispatch<SetStateAction<string>>;
  pick: (hit: SessionSearchHit) => void;
  close: () => void;
}) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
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
}

function useSearchController(onSelect: (hit: SessionSearchHit) => void, projectId: string | undefined, projects: WorkspaceInfo[]) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const scope = useSearchScope(projectId, projects);
  const { hits, loading } = useSessionSearch(query, scope.workspaceId);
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
  const toggleScope = () => {
    setOpen(true);
    setActiveIndex(-1);
    scope.toggle();
  };
  const onKeyDown = searchKeyDown({
    hits,
    open,
    ready,
    loading,
    activeIndex,
    setOpen,
    setActiveIndex,
    setQuery,
    pick,
    close,
  });
  return {
    query,
    setQuery,
    open,
    setOpen,
    activeIndex,
    setActiveIndex,
    hits,
    loading,
    ready,
    pick,
    clear,
    close,
    onKeyDown,
    scope,
    toggleScope,
  };
}

function SearchResultRow({
  hit,
  index,
  activeIndex,
  projects,
  onPick,
  onHover,
}: {
  hit: SessionSearchHit;
  index: number;
  activeIndex: number;
  projects: WorkspaceInfo[];
  onPick: (hit: SessionSearchHit) => void;
  onHover: (index: number) => void;
}) {
  const project = projects.find((item) => item.id === hit.session.workspaceId);
  const label = project ? workspaceLabel(project) : undefined;
  return (
    <button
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
      {(label || hit.session.archived) && (
        <span className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground">
          {label && <span className="truncate">{label}</span>}
          {hit.session.archived ? <span className="rounded bg-muted px-1 py-0.5">归档</span> : null}
        </span>
      )}
    </button>
  );
}

function SearchScopeBar({
  scope,
  projectLabel,
  canToggle,
  onToggleScope,
}: {
  scope: 'project' | 'all';
  projectLabel?: string;
  canToggle: boolean;
  onToggleScope: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 text-[10px] text-muted-foreground">
      <span className="truncate">{scope === 'all' ? '全部项目' : `项目：${projectLabel ?? '当前项目'}`}</span>
      {canToggle && (
        <button
          type="button"
          aria-pressed={scope === 'all'}
          className="shrink-0 rounded px-1 py-0.5 hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggleScope}
        >
          {scope === 'all' ? '只搜当前项目' : '搜索全部项目'}
        </button>
      )}
    </div>
  );
}

function SearchResults({
  hits,
  loading,
  activeIndex,
  projects,
  scope,
  projectLabel,
  canToggle,
  onToggleScope,
  onPick,
  onHover,
}: {
  hits: SessionSearchHit[];
  loading: boolean;
  activeIndex: number;
  projects: WorkspaceInfo[];
  scope: 'project' | 'all';
  projectLabel?: string;
  canToggle: boolean;
  onToggleScope: () => void;
  onPick: (hit: SessionSearchHit) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-lg border border-border bg-popover shadow-lg">
      <SearchScopeBar scope={scope} projectLabel={projectLabel} canToggle={canToggle} onToggleScope={onToggleScope} />
      <div id="session-search-results" role="listbox" aria-label="会话搜索结果">
        {loading ? (
          <div role="status" aria-live="polite" className="px-3 py-2.5 text-xs text-muted-foreground">
            搜索中…
          </div>
        ) : hits.length === 0 ? (
          <div className="px-3 py-2.5 text-xs text-muted-foreground">
            {scope === 'project' ? '当前项目没有匹配的会话' : '没有匹配的会话'}
          </div>
        ) : (
          hits.map((hit, index) => (
            <SearchResultRow
              key={`${hit.sessionId}-${hit.messageId ?? 'title'}`}
              hit={hit}
              index={index}
              activeIndex={activeIndex}
              projects={projects}
              onPick={onPick}
              onHover={onHover}
            />
          ))
        )}
      </div>
    </div>
  );
}

function closeIfOutside(event: FocusEvent<HTMLElement>, close: () => void) {
  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close();
}

interface Props {
  onSelect: (hit: SessionSearchHit) => void;
  projectId?: string;
  projects?: WorkspaceInfo[];
}

/** 侧栏会话全文搜索；默认跟随当前项目，范围按钮可切到全部项目，归档结果带标记。 */
export default function SessionSearch({ onSelect, projectId, projects = [] }: Props) {
  const search = useSearchController(onSelect, projectId, projects);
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
          projects={projects}
          scope={search.scope.scope}
          projectLabel={search.scope.projectLabel}
          canToggle={search.scope.canToggle}
          onToggleScope={search.toggleScope}
          onPick={search.pick}
          onHover={search.setActiveIndex}
        />
      )}
    </search>
  );
}
