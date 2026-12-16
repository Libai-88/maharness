// ui/src/components/chat/ActivitySummary.tsx —— 过程摘要：点阵进度 + 可展开标题
// 点阵只表达真实步骤数：失败步标红，运行中末位点用金色呼吸；其余为苔绿。
import { ChevronRight as IconChevronRight } from 'lucide-react';
import type { ActivitySummary } from '../../chat/activity';
import { cn } from '@/lib/utils';

const DOT_KEYS = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'] as const;

function ProcessDots({ summary }: { summary: ActivitySummary }) {
  const count = Math.min(Math.max(summary.steps, 1), DOT_KEYS.length);
  const failed = Math.min(summary.failedCount, count);
  const running = summary.latest?.status === 'running';
  return (
    <span className="chat-process-dots" aria-hidden="true">
      {DOT_KEYS.slice(0, count).map((key, index) => {
        const isLast = index === count - 1;
        const state = index >= count - failed ? 'failed' : running && isLast ? 'running' : 'done';
        return <i key={key} data-state={state} />;
      })}
    </span>
  );
}

export default function ActivitySummaryBar({
  summary,
  expanded,
  onToggle,
}: {
  summary: ActivitySummary;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="activity-summary"
      aria-expanded={expanded}
      onClick={onToggle}
      className="chat-process-summary group inline-flex w-fit max-w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-2 py-1 text-left text-[13px] text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <ProcessDots summary={summary} />
      <span className="chat-process-title font-medium text-foreground/80">{expanded ? '收起处理过程' : summary.headline}</span>
      <span className="chat-process-meta hidden font-mono text-[10px] text-muted-foreground/70 sm:inline">{summary.detail}</span>
      <IconChevronRight
        className={cn(
          'chat-process-chevron size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-out',
          expanded && 'rotate-90',
        )}
      />
    </button>
  );
}
