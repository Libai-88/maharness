import { useState } from 'react';
import { ChevronRight, File, Folder, Link2 } from 'lucide-react';
import { cn } from 'cn';
import { oneOf, records, text } from './props';
import type { GenUiComponent } from './types';

const statusLabel = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  clean: '',
} as const;

export const FileTree: GenUiComponent = ({ props }) => {
  const items = records(props.items)
    .map((item) => ({
      path: text(item.path ?? item.name),
      status: oneOf(item.status, ['modified', 'added', 'deleted', 'clean'] as const, 'clean'),
    }))
    .filter((item) => item.path);
  const collapsible = props.collapsible !== false;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const visible = items.filter((item) => ![...collapsed].some((folder) => item.path.startsWith(folder) && item.path !== folder));
  if (items.length === 0) return <div className="text-sm text-muted-foreground">暂无文件</div>;
  const toggleFolder = (path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  return (
    <ul className="flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/60 bg-muted/20 p-2" aria-label="文件树">
      {visible.map((item) => (
        <FileEntry
          key={item.path}
          item={item}
          collapsible={collapsible}
          isCollapsed={collapsed.has(item.path)}
          onToggle={() => toggleFolder(item.path)}
        />
      ))}
    </ul>
  );
};

type FileEntryProps = {
  item: { path: string; status: keyof typeof statusLabel };
  collapsible: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
};

function FileEntry({ item, collapsible, isCollapsed, onToggle }: FileEntryProps) {
  const depth = Math.min(3, item.path.split('/').length - 1);
  const isFolder = item.path.endsWith('/');
  const name = item.path.replace(/\/$/, '').split('/').pop() ?? item.path;
  return (
    <li
      className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs hover:bg-muted/50"
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      {isFolder && collapsible ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!isCollapsed}
          aria-label={`${isCollapsed ? '展开' : '收起'} ${name}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:ring-2 focus-visible:ring-[var(--brand-moss)]/25 focus-visible:outline-none"
        >
          <ChevronRight
            className={cn('size-3 shrink-0 text-muted-foreground transition-transform', !isCollapsed && 'rotate-90')}
            aria-hidden="true"
          />
          <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span
            className={cn(
              'truncate font-mono text-[11.5px]',
              item.status === 'deleted' ? 'text-muted-foreground line-through' : 'text-foreground/85',
            )}
          >
            {name}
          </span>
        </button>
      ) : (
        <>
          {isFolder ? (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <File className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span
            className={cn(
              'truncate font-mono text-[11.5px]',
              item.status === 'deleted' ? 'text-muted-foreground line-through' : 'text-foreground/85',
            )}
          >
            {name}
          </span>
        </>
      )}
      <FileStatus status={item.status} />
    </li>
  );
}

function FileStatus({ status }: { status: keyof typeof statusLabel }) {
  return statusLabel[status] ? (
    <span
      className={cn(
        'ml-auto shrink-0 text-[10px] font-medium',
        status === 'modified' ? 'text-[var(--brand-gold)]' : status === 'added' ? 'text-[var(--brand-moss)]' : 'text-destructive',
      )}
      title={status}
    >
      {statusLabel[status]}
    </span>
  ) : null;
}

function safeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:|\/|#material=)/i.test(href.trim());
}

export const SourceList: GenUiComponent = ({ props }) => {
  const items = records(props.items)
    .map((item) => ({
      title: text(item.title ?? item.name),
      href: text(item.href ?? item.url),
      note: text(item.note ?? item.detail),
      kind: text(item.kind, '来源'),
    }))
    .filter((item) => item.title);
  if (items.length === 0) return <div className="text-sm text-muted-foreground">暂无来源</div>;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: A source can appear more than once with separate notes.
        <li key={`${item.title}-${index}`} className="flex min-w-0 items-start gap-2.5 rounded-lg border border-border/55 px-3 py-2">
          <Link2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            {item.href && safeHref(item.href) ? (
              <a
                href={item.href}
                target={item.href.startsWith('#') ? undefined : '_blank'}
                rel={item.href.startsWith('#') ? undefined : 'noreferrer'}
                className="block truncate text-sm text-foreground/90 underline decoration-border underline-offset-2 hover:decoration-foreground"
              >
                {item.title}
              </a>
            ) : (
              <span className="block truncate text-sm text-foreground/90">{item.title}</span>
            )}
            <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
              <span className="shrink-0">{item.kind}</span>
              {item.note ? <span className="truncate">{item.note}</span> : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
};
