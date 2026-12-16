import { type ComponentProps, forwardRef, useEffect, useMemo, useState } from 'react';
import { ListTree as IconOutline, Search as IconSearch } from 'lucide-react';
import type { OutlineEntry, OutlineTone } from '../../chat/outline';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

const TONE_DOT: Record<OutlineTone, string> = {
  running: 'bg-state-success',
  warning: 'bg-state-warning',
  success: 'bg-state-success',
  danger: 'bg-state-danger',
  muted: 'bg-muted-foreground/50',
};

function useMobileViewport() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const sync = () => setMobile(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return mobile;
}

const OutlineTrigger = forwardRef<HTMLButtonElement, ComponentProps<typeof Button> & { count: number }>(function OutlineTrigger(
  { count, ...props },
  ref,
) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="sm"
      data-testid="session-outline-trigger"
      aria-label={`会话目录 ${count}`}
      title={`会话目录（Alt+↑ / Alt+↓）· ${count} 轮`}
      className="chat-outline-trigger h-7 gap-1 rounded-full px-2 text-[12px] text-muted-foreground hover:text-foreground"
      {...props}
    >
      <IconOutline className="size-3.5" aria-hidden="true" />
      <span>
        目录 <span className="chat-outline-count font-mono text-[10px] text-muted-foreground/65">{count}</span>
      </span>
    </Button>
  );
});

function OutlineItem({
  entry,
  index,
  activeAnchorId,
  onPick,
}: {
  entry: OutlineEntry;
  index: number;
  activeAnchorId?: string | null;
  onPick: (anchorId: string) => void;
}) {
  const active = activeAnchorId === entry.anchorId;
  return (
    <li>
      <button
        type="button"
        data-testid="outline-item"
        data-anchor-id={entry.anchorId}
        data-active={active ? 'true' : undefined}
        onClick={() => onPick(entry.anchorId)}
        className={cn(
          'chat-outline-item flex w-full min-w-0 items-start gap-2 rounded-[10px] px-2 py-2 text-left text-sm transition-colors duration-150',
          'hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
          active && 'bg-state-attention text-foreground',
        )}
      >
        <span className="chat-outline-num pt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground/60" aria-hidden="true">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-[13px] leading-snug">{entry.title}</span>
          {entry.statusLabel && (
            <span className="chat-outline-state inline-flex items-center gap-1 text-[10.5px] text-muted-foreground">
              <span className={cn('size-1.5 rounded-full', TONE_DOT[entry.statusTone ?? 'muted'])} aria-hidden="true" />
              {entry.statusLabel}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function OutlineList({
  entries,
  activeAnchorId,
  onPick,
}: {
  entries: OutlineEntry[];
  activeAnchorId?: string | null;
  onPick: (anchorId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const filterable = entries.length > 12;
  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return keyword ? entries.filter((entry) => entry.title.toLowerCase().includes(keyword)) : entries;
  }, [entries, query]);
  return (
    <div className="flex min-h-0 flex-col">
      {filterable && (
        <div className="relative border-b border-border/60 p-2">
          <IconSearch
            className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="筛选会话目录"
            placeholder="筛选提问…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 pl-7 text-sm"
          />
        </div>
      )}
      <ul
        className="chat-outline-list max-h-[min(58dvh,26rem)] min-h-0 list-none overflow-y-auto overscroll-contain p-1.5"
        aria-label="会话轮次"
      >
        {visible.map((entry) => (
          <OutlineItem
            key={entry.id}
            entry={entry}
            index={entries.findIndex((item) => item.id === entry.id)}
            activeAnchorId={activeAnchorId}
            onPick={onPick}
          />
        ))}
        {!visible.length && <li className="px-3 py-6 text-center text-xs text-muted-foreground">没有匹配的提问</li>}
      </ul>
    </div>
  );
}

function MobileOutlineSheet({
  entries,
  activeAnchorId,
  open,
  onOpenChange,
  onPick,
}: {
  entries: OutlineEntry[];
  activeAnchorId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (anchorId: string) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <OutlineTrigger count={entries.length} />
      </SheetTrigger>
      <SheetContent
        data-testid="session-outline-sheet"
        side="right"
        className="chat-outline-sheet w-[min(88vw,22rem)] gap-0 p-0 sm:max-w-sm"
      >
        <SheetHeader className="chat-outline-sheet-head border-b border-border/60 px-4 py-3">
          <SheetTitle className="flex items-center gap-1.5 text-sm">
            <IconOutline className="size-3.5" aria-hidden="true" />
            会话目录
          </SheetTitle>
          <SheetDescription className="text-xs">共 {entries.length} 轮提问，点击跳转</SheetDescription>
        </SheetHeader>
        <OutlineList entries={entries} activeAnchorId={activeAnchorId} onPick={onPick} />
      </SheetContent>
    </Sheet>
  );
}

export default function SessionOutline({
  entries,
  activeAnchorId,
  onJump,
}: {
  entries: OutlineEntry[];
  activeAnchorId?: string | null;
  onJump: (anchorId: string) => void;
}) {
  const mobile = useMobileViewport();
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  const pick = (anchorId: string) => {
    onJump(anchorId);
    setOpen(false);
  };
  if (mobile) {
    return <MobileOutlineSheet entries={entries} activeAnchorId={activeAnchorId} open={open} onOpenChange={setOpen} onPick={pick} />;
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <OutlineTrigger count={entries.length} />
      </PopoverTrigger>
      <PopoverContent
        data-testid="session-outline-popover"
        align="start"
        side="bottom"
        className="chat-outline-popover w-80 gap-0 p-0 data-open:duration-[160ms]"
      >
        <div className="chat-outline-head flex items-center justify-between border-b border-border/60 px-3 py-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium">
            <IconOutline className="size-3.5 text-muted-foreground" aria-hidden="true" />
            会话目录
          </span>
          <span className="font-mono text-[10px] text-muted-foreground/70">{entries.length} 轮 · Alt+↑/↓</span>
        </div>
        <OutlineList entries={entries} activeAnchorId={activeAnchorId} onPick={pick} />
        <div className="chat-outline-foot flex items-center justify-between border-t border-border/60 px-4 py-2 text-[10px] text-muted-foreground/70">
          <span>Alt + ↑ / ↓ 逐轮跳转</span>
          <span>共 {entries.length} 轮</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
