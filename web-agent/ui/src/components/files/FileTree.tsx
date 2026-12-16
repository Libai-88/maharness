import { useState } from 'react';
import { ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { cn } from 'cn';
import { fileApi } from '../../api';
import { formatFileSize, sortTreeEntries, type TreeEntry } from '../../files-view';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import FileGlyph from './FileGlyph';

interface NodeProps {
  entry: TreeEntry;
  path: string;
  depth: number;
  selected: string;
  session?: string;
  workspaceId?: string;
  onOpen: (path: string) => void;
}

function useFolderChildren(path: string, session?: string, workspaceId?: string) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<TreeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next || children !== null || loading) return;
    setLoading(true);
    fileApi
      .tree(path, session, workspaceId)
      .then((result) => {
        setChildren(sortTreeEntries(result.entries));
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  };
  return { open, children, error, loading, change };
}

function FolderRow({ entry, depth, open, count }: { entry: TreeEntry; depth: number; open: boolean; count: number | null }) {
  return (
    <CollapsibleTrigger asChild>
      <button
        type="button"
        title={entry.name}
        style={{ paddingLeft: depth * 14 + 10 }}
        className="flex h-9 w-full items-center gap-1.5 rounded-lg pr-2 text-left text-[13px] text-foreground/80 outline-none transition-colors duration-150 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/35"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90')}
        />
        {open ? (
          <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 text-state-warning/90" />
        ) : (
          <Folder aria-hidden="true" className="size-3.5 shrink-0 text-state-warning/90" />
        )}
        <span className="truncate">{entry.name}</span>
        {count !== null && (
          <span aria-hidden="true" className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
            {count}
          </span>
        )}
      </button>
    </CollapsibleTrigger>
  );
}

function FileRow({
  entry,
  rel,
  depth,
  selected,
  onOpen,
}: {
  entry: TreeEntry;
  rel: string;
  depth: number;
  selected: boolean;
  onOpen: (path: string) => void;
}) {
  return (
    <button
      type="button"
      title={rel}
      aria-pressed={selected}
      onClick={() => onOpen(rel)}
      style={{ paddingLeft: depth * 14 + 10 }}
      className={cn(
        'relative flex h-9 w-full items-center gap-1.5 rounded-lg pr-2 text-left text-[13px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring/35',
        selected ? 'bg-[var(--page-wash-gold)] font-medium text-foreground' : 'text-foreground/80 hover:bg-muted/50 hover:text-foreground',
      )}
    >
      {selected && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-state-landed" />}
      <FileGlyph path={entry.name} />
      <span className="truncate">{entry.name}</span>
      <span aria-hidden="true" className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
        {formatFileSize(entry.size)}
      </span>
    </button>
  );
}

function FolderChildren({
  folder,
  rel,
  depth,
  selected,
  session,
  workspaceId,
  onOpen,
}: {
  folder: ReturnType<typeof useFolderChildren>;
  rel: string;
  depth: number;
  selected: string;
  session?: string;
  workspaceId?: string;
  onOpen: (path: string) => void;
}) {
  if (folder.error) return <p className="px-3 py-2 text-xs text-destructive">{folder.error}</p>;
  if (folder.loading || folder.children === null) return <Skeleton className="mx-3 my-2 h-6" />;
  if (folder.children.length === 0) {
    return (
      <p style={{ paddingLeft: (depth + 1) * 14 + 26 }} className="py-2 text-xs text-muted-foreground">
        空目录
      </p>
    );
  }
  return (
    <div className="relative">
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-1 w-px bg-border/55" style={{ left: depth * 14 + 18 }} />
      {folder.children.map((child) => (
        <TreeNode
          key={child.name}
          entry={child}
          path={rel}
          depth={depth + 1}
          selected={selected}
          session={session}
          workspaceId={workspaceId}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function TreeNode({ entry, path, depth, selected, session, workspaceId, onOpen }: NodeProps) {
  const rel = path === '.' ? entry.name : `${path}/${entry.name}`;
  const folder = useFolderChildren(rel, session, workspaceId);
  if (entry.type === 'file') {
    return <FileRow entry={entry} rel={rel} depth={depth} selected={selected === rel} onOpen={onOpen} />;
  }
  return (
    <Collapsible open={folder.open} onOpenChange={folder.change}>
      <FolderRow entry={entry} depth={depth} open={folder.open} count={folder.children?.length ?? null} />
      <CollapsibleContent>
        <FolderChildren
          folder={folder}
          rel={rel}
          depth={depth}
          selected={selected}
          session={session}
          workspaceId={workspaceId}
          onOpen={onOpen}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

export default function FileTree({
  roots,
  selected,
  resetKey,
  session,
  workspaceId,
  onOpen,
}: {
  roots: TreeEntry[] | null;
  selected: string;
  resetKey: string;
  session?: string;
  workspaceId?: string;
  onOpen: (path: string) => void;
}) {
  if (roots === null) {
    return (
      <div className="flex flex-col gap-1.5 px-1 py-1" data-testid="file-tree-loading">
        <Skeleton className="h-8 w-full rounded-lg" />
        <Skeleton className="h-8 w-[88%] rounded-lg" />
        <Skeleton className="h-8 w-[72%] rounded-lg" />
      </div>
    );
  }
  if (roots.length === 0) return <p className="px-3 py-6 text-center text-xs text-muted-foreground">空目录</p>;
  const sorted = sortTreeEntries(roots);
  return (
    <div className="flex flex-col gap-0.5">
      {sorted.map((entry) => (
        <TreeNode
          key={`${resetKey}-${entry.name}`}
          entry={entry}
          path="."
          depth={0}
          selected={selected}
          session={session}
          workspaceId={workspaceId}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
