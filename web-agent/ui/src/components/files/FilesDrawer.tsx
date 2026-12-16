import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Folder, GitBranch, RefreshCw, Search, X } from 'lucide-react';
import { cn } from 'cn';
import type { WorkspaceInfo } from '../../workspace-types';
import { formatFileSize, pathSegments, splitMatch, type TreeEntry } from '../../files-view';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import FilesWorkspaceMenu from '../FilesWorkspaceMenu';
import FileTree from './FileTree';
import GitLedger from './GitLedger';

interface SearchResult {
  path: string;
  size: number;
}

function DrawerHeader({
  current,
  roots,
  workspaces,
  wsOpen,
  onWsOpenChange,
  onSelectWorkspace,
  onAddWorkspace,
}: {
  current: string;
  roots: TreeEntry[] | null;
  workspaces: WorkspaceInfo[];
  wsOpen: boolean;
  onWsOpenChange: (open: boolean) => void;
  onSelectWorkspace: (workspace: WorkspaceInfo) => void;
  onAddWorkspace: (path: string) => Promise<void>;
}) {
  return (
    <div className="px-4 pt-4">
      <p className="mb-1.5 text-[10px] font-medium tracking-[0.18em] text-muted-foreground">当前工作区</p>
      <FilesWorkspaceMenu
        current={current}
        workspaces={workspaces}
        open={wsOpen}
        onOpenChange={onWsOpenChange}
        onSelect={onSelectWorkspace}
        onAdd={onAddWorkspace}
      />
      <div className="mt-2 flex items-center justify-between gap-2 px-0.5 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate font-mono" title={current}>
          {current}
        </span>
        {roots && <span className="shrink-0 tabular-nums">{roots.length} 项</span>}
      </div>
    </div>
  );
}

function useSlashFocus(inputRef: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inputRef]);
}

function SearchBar({
  search,
  onSearchChange,
  onRefresh,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useSlashFocus(inputRef);
  return (
    <div className="flex items-center gap-1.5 px-4">
      <div className="relative min-w-0 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          aria-label="搜索文件"
          placeholder="搜索文件名…"
          className="h-9 pr-10 pl-8 text-[13px]"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
        />
        {search ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-0 right-0 size-9 rounded-lg text-muted-foreground hover:text-foreground"
            aria-label="清空搜索"
            onClick={() => onSearchChange('')}
          >
            <X />
          </Button>
        ) : (
          <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-border/70 bg-muted/55 px-1.5 font-mono text-[10px] leading-4 text-muted-foreground">
            /
          </kbd>
        )}
      </div>
      <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label="刷新文件树" onClick={onRefresh}>
        <RefreshCw />
      </Button>
    </div>
  );
}

function SearchResultRow({ result, query, onOpen }: { result: SearchResult; query: string; onOpen: (path: string) => void }) {
  const segments = pathSegments(result.path);
  const name = segments.at(-1) ?? result.path;
  const parent = segments.slice(0, -1).join(' / ');
  return (
    <button
      type="button"
      title={result.path}
      onClick={() => onOpen(result.path)}
      className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none transition-colors duration-150 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/35"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-foreground/90">
          {splitMatch(name, query).map((part, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: 搜索高亮分段无稳定主键，位置即身份
              key={index}
              className={cn(part.match && 'rounded-[3px] bg-[var(--state-attention-bg)] px-0.5 font-semibold text-foreground')}
            >
              {part.text}
            </span>
          ))}
        </p>
        {parent && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{parent}</p>}
      </div>
      <span className="mt-0.5 shrink-0 text-[10px] tabular-nums text-muted-foreground">{formatFileSize(result.size)}</span>
    </button>
  );
}

function SearchResults({ query, results, onOpen }: { query: string; results: SearchResult[] | null; onOpen: (path: string) => void }) {
  if (results === null) {
    return (
      <div className="flex flex-col gap-1.5 px-1 py-1">
        <Skeleton className="h-10 w-full rounded-lg" />
        <Skeleton className="h-10 w-[92%] rounded-lg" />
        <Skeleton className="h-10 w-[80%] rounded-lg" />
      </div>
    );
  }
  if (results.length === 0) {
    return (
      <div className="mx-1 mt-1 rounded-xl border border-dashed border-border/80 bg-card/40 px-4 py-5 text-center">
        <p className="text-[13px] font-medium">无匹配文件</p>
        <p className="mt-1 text-[11px] text-muted-foreground">换个关键词试试</p>
      </div>
    );
  }
  return (
    <div>
      <p className="px-2.5 pb-1.5 text-[10px] font-medium tracking-[0.12em] text-muted-foreground">找到 {results.length} 个文件</p>
      <div className="flex flex-col gap-0.5">
        {results.map((result) => (
          <SearchResultRow key={result.path} result={result} query={query} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

function FileListArea({
  current,
  roots,
  search,
  results,
  selected,
  sessionId,
  workspaceId,
  onOpen,
}: Pick<TabsProps, 'current' | 'roots' | 'search' | 'results' | 'selected' | 'sessionId' | 'workspaceId' | 'onOpen'>) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-2.5 pb-4">
        {search.trim() ? (
          <SearchResults query={search.trim()} results={results} onOpen={onOpen} />
        ) : (
          <FileTree roots={roots} selected={selected} resetKey={current} session={sessionId} workspaceId={workspaceId} onOpen={onOpen} />
        )}
      </div>
    </ScrollArea>
  );
}

function FilesTab({ current, roots, search, results, selected, sessionId, workspaceId, onSearchChange, onRefresh, onOpen }: TabsProps) {
  return (
    <TabsContent value="files" className="flex min-h-0 flex-1 flex-col gap-2 pt-3">
      <SearchBar search={search} onSearchChange={onSearchChange} onRefresh={onRefresh} />
      <FileListArea
        current={current}
        roots={roots}
        search={search}
        results={results}
        selected={selected}
        sessionId={sessionId}
        workspaceId={workspaceId}
        onOpen={onOpen}
      />
    </TabsContent>
  );
}

interface DrawerProps {
  current: string;
  roots: TreeEntry[] | null;
  workspaces: WorkspaceInfo[];
  wsOpen: boolean;
  search: string;
  results: SearchResult[] | null;
  selected: string;
  sessionId?: string;
  workspaceId?: string;
  onWsOpenChange: (open: boolean) => void;
  onSelectWorkspace: (workspace: WorkspaceInfo) => void;
  onAddWorkspace: (path: string) => Promise<void>;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  onOpen: (path: string) => void;
  frameworkSlot?: ReactNode;
}

type TabsProps = Pick<
  DrawerProps,
  'current' | 'roots' | 'search' | 'results' | 'selected' | 'sessionId' | 'workspaceId' | 'onSearchChange' | 'onRefresh' | 'onOpen'
>;

function DrawerTabs({ current, roots, search, results, selected, sessionId, workspaceId, onSearchChange, onRefresh, onOpen }: TabsProps) {
  return (
    <Tabs defaultValue="files" className="mt-3 min-h-0 flex-1 gap-0">
      <TabsList variant="line" className="mx-4 h-9 w-[calc(100%-2rem)] justify-start gap-4 rounded-none border-b border-border/70 p-0">
        <TabsTrigger value="files" className="h-9 flex-none px-1 text-[13px] after:bottom-0">
          <Folder aria-hidden="true" />
          文件
        </TabsTrigger>
        <TabsTrigger value="git" className="h-9 flex-none px-1 text-[13px] after:bottom-0">
          <GitBranch aria-hidden="true" />
          Git
        </TabsTrigger>
      </TabsList>
      <FilesTab
        current={current}
        roots={roots}
        search={search}
        results={results}
        selected={selected}
        sessionId={sessionId}
        workspaceId={workspaceId}
        onSearchChange={onSearchChange}
        onRefresh={onRefresh}
        onOpen={onOpen}
      />
      <TabsContent value="git" className="flex min-h-0 flex-1 flex-col pt-3">
        <GitLedger
          key={`${current}-${sessionId ?? ''}-${workspaceId ?? ''}`}
          session={sessionId}
          workspaceId={workspaceId}
          onOpen={onOpen}
        />
      </TabsContent>
    </Tabs>
  );
}

export default function FilesDrawer(props: DrawerProps) {
  const {
    current,
    roots,
    workspaces,
    wsOpen,
    search,
    results,
    selected,
    sessionId,
    workspaceId,
    onWsOpenChange,
    onSelectWorkspace,
    onAddWorkspace,
    onSearchChange,
    onRefresh,
    onOpen,
    frameworkSlot,
  } = props;
  return (
    <div className="flex h-full min-h-0 flex-col bg-card/45">
      <DrawerHeader
        current={current}
        roots={roots}
        workspaces={workspaces}
        wsOpen={wsOpen}
        onWsOpenChange={onWsOpenChange}
        onSelectWorkspace={onSelectWorkspace}
        onAddWorkspace={onAddWorkspace}
      />
      <DrawerTabs
        current={current}
        roots={roots}
        search={search}
        results={results}
        selected={selected}
        sessionId={sessionId}
        workspaceId={workspaceId}
        onSearchChange={onSearchChange}
        onRefresh={onRefresh}
        onOpen={onOpen}
      />
      <div className="border-t border-border/60 px-4 py-2.5 empty:hidden">{frameworkSlot}</div>
    </div>
  );
}
