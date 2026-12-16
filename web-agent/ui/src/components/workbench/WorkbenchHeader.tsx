import { ExternalLink, RefreshCw } from 'lucide-react';
import { formatWorkbenchDate, summarizeToday } from '../../workbench';
import type { WorkbenchSummary } from '../../workbench-api';
import { Button } from '../ui/button';

interface Props {
  summary: WorkbenchSummary;
  onRefresh: () => void;
  onOpenWorkbench?: () => void;
}

export default function WorkbenchHeader({ summary, onRefresh, onOpenWorkbench }: Props) {
  const date = formatWorkbenchDate(summary.today);
  const narrative = summarizeToday(summary);
  return (
    <header className="flex flex-wrap items-end justify-between gap-5 border-b border-border/70 pb-5">
      <div className="flex min-w-0 items-end gap-4 sm:gap-5">
        <time dateTime={summary.today} title={summary.today} className="flex shrink-0 items-end gap-2">
          <span className="font-display text-[52px] leading-[0.78] tracking-[-0.04em] text-foreground">{date.day}</span>
          <span className="mb-1.5 flex flex-col gap-1 text-[11px] leading-none text-muted-foreground">
            <span className="font-medium text-foreground/75">{date.monthLabel}</span>
            <span>{date.weekday}</span>
          </span>
        </time>
        <div className="min-w-0 pb-0.5">
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">{date.year} · 今日案头</p>
          <h1 className="mt-1.5 text-[24px] leading-tight font-medium tracking-[-0.03em] sm:text-[28px]">今天从这里继续</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{narrative}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onRefresh}>
          <RefreshCw data-icon="inline-start" />
          刷新
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onOpenWorkbench} disabled={!onOpenWorkbench}>
          <ExternalLink data-icon="inline-start" />
          完整工作台
        </Button>
      </div>
    </header>
  );
}
