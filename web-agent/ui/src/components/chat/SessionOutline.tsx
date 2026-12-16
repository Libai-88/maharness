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
      aria-label="会话目录"
      title={`会话目录（Alt+↑ / Alt+↓）· ${count} 轮`}
      className="h-7 gap-1 rounded-full px-2 text-[12px] text-muted-foreground hover:text-foreground"
      {...props}
    >
      <IconOutline className="size-3.5" aria-hidden="true" />
      <span>目录</span>
    </Button>
  );
});

function OutlineItem({
  entry,
  activeAnchorId,
  onPick,
}: {
  entry: OutlineEntry;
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
          'flex w-full min-w-0 items-start gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors duration-150',
          'hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
          active && 'bg-state-attention text-foreground',
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-[13px] leading-snug">{entry.title}</span>
          {entry.statusLabel && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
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
      <ul className="max-h-[min(58dvh,26rem)] min-h-0 list-none overflow-y-auto overscroll-contain p-1.5" aria-label="会话轮次">
        {visible.map((entry) => (
          <OutlineItem key={entry.id} entry={entry} activeAnchorId={activeAnchorId} onPick={onPick} />
        ))}
        {!visible.length && <li className="px-3 py-6 text-center text-xs text-muted-foreground">没有匹配的提问</li>}
      </ul>
    </div>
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
  const trigger = <OutlineTrigger count={entries.length} />;
  if (mobile) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent data-testid="session-outline-sheet" side="right" className="w-[min(88vw,22rem)] gap-0 p-0 sm:max-w-sm">
          <SheetHeader className="border-b border-border/60 px-4 py-3">
            <SheetTitle className="text-sm">会话目录</SheetTitle>
            <SheetDescription className="text-xs">共 {entries.length} 轮提问，点击跳转</SheetDescription>
          </SheetHeader>
          <OutlineList entries={entries} activeAnchorId={activeAnchorId} onPick={pick} />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        data-testid="session-outline-popover"
        align="start"
        side="bottom"
        className="w-80 gap-0 p-0 data-open:duration-[160ms]"
      >
        <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
          <span className="text-xs font-medium">会话目录</span>
          <span className="text-[11px] text-muted-foreground">{entries.length} 轮 · Alt+↑/↓</span>
        </div>
        <OutlineList entries={entries} activeAnchorId={activeAnchorId} onPick={pick} />
      </PopoverContent>
    </Popover>
  );
}
