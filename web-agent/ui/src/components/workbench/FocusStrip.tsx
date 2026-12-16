import { ArrowRight, Check, Play, RefreshCw } from 'lucide-react';
import { formatItemMeta, type FocusCandidate } from '../../workbench';
import type { WorkbenchItem } from '../../workbench-api';
import { Button } from '../ui/button';

interface Props {
  candidate: FocusCandidate | null;
  total: number;
  busy: boolean;
  onCycle: () => void;
  onExecute: (item: WorkbenchItem) => void;
  onComplete: (item: WorkbenchItem) => void;
  onQuickAdd: () => void;
  onChat?: () => void;
}

function groupToneClass(group: FocusCandidate['group']): string {
  if (group === 'overdue') return 'bg-destructive/10 text-destructive';
  if (group === 'today') return 'bg-state-attention text-foreground/80';
  return 'bg-muted text-muted-foreground';
}

function FocusEmpty({ onQuickAdd, onChat }: Pick<Props, 'onQuickAdd' | 'onChat'>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">现在先做这一件</p>
        <p className="mt-2 text-[19px] leading-snug font-medium tracking-[-0.02em]">今天还没有安排</p>
        <p className="mt-1 text-sm text-muted-foreground">写下一件事，或者去对话里把今天拆成几步。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onQuickAdd}>
          记一件事
        </Button>
        {onChat && (
          <Button type="button" size="sm" variant="ghost" onClick={onChat}>
            去对话里拆解今天
            <ArrowRight data-icon="inline-end" />
          </Button>
        )}
      </div>
    </div>
  );
}

function FocusContent({ candidate, total, busy, onCycle, onExecute, onComplete }: Props & { candidate: FocusCandidate }) {
  const { item, group, groupLabel } = candidate;
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0 lg:flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">现在先做这一件</p>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${groupToneClass(group)}`}>{groupLabel}</span>
        </div>
        <p className="mt-2 truncate text-[19px] leading-snug font-medium tracking-[-0.02em]" title={item.title}>
          {item.title}
        </p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{formatItemMeta(item)}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => onExecute(item)} disabled={busy} aria-label={`交给 maharness 执行：${item.title}`}>
          <Play data-icon="inline-start" />
          交给 maharness 执行
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onComplete(item)}
          disabled={busy}
          aria-label={`完成 ${item.title}`}
        >
          <Check data-icon="inline-start" />
          完成
        </Button>
        {total > 1 && (
          <Button type="button" size="sm" variant="ghost" onClick={onCycle} aria-label="换一件">
            <RefreshCw data-icon="inline-start" />
            换一件
          </Button>
        )}
      </div>
    </div>
  );
}

export default function FocusStrip(props: Props) {
  return (
    <section
      data-testid="workbench-focus"
      className="relative overflow-hidden rounded-2xl border border-border/70 bg-card px-5 py-5 shadow-[var(--shadow-2xs)] sm:px-6"
    >
      <span className="absolute inset-y-0 left-0 w-[3px] bg-state-landed/70" aria-hidden="true" />
      {props.candidate ? (
        <FocusContent {...props} candidate={props.candidate} />
      ) : (
        <FocusEmpty onQuickAdd={props.onQuickAdd} onChat={props.onChat} />
      )}
    </section>
  );
}
