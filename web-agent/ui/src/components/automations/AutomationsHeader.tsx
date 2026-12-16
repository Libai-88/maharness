import { Plus, RefreshCw } from 'lucide-react';
import type { Automation } from '../../automation-api';
import { automationCounts, formatTime, nextActiveAutomation, triggerSummary } from '../../automation-view';
import { Button } from '../ui/button';

interface Props {
  automations: Automation[];
  onRefresh: () => void;
  onNewDraft: () => void;
}

function NextShiftStrip({ item }: { item: Automation }) {
  return (
    <div
      data-testid="automation-next-shift"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border/70 bg-card/60 px-3.5 py-2.5 text-sm"
    >
      <span className="text-[10px] font-medium tracking-[0.16em] text-muted-foreground">下一班</span>
      <span className="font-mono text-sm font-medium tabular-nums text-foreground/90">{formatTime(item.nextDueAt ?? 0)}</span>
      <span className="text-muted-foreground" aria-hidden="true">
        ·
      </span>
      <span className="min-w-0 max-w-full truncate font-medium" title={item.name}>
        {item.name}
      </span>
      <span className="w-full truncate text-xs text-muted-foreground sm:ml-auto sm:w-auto">{triggerSummary(item.trigger)}</span>
    </div>
  );
}

export default function AutomationsHeader({ automations, onRefresh, onNewDraft }: Props) {
  const counts = automationCounts(automations);
  const next = nextActiveAutomation(automations);
  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">自动化 · 值守时刻表</p>
          <h1 className="mt-1 text-[26px] leading-tight font-semibold tracking-[-0.03em]">我的自动化</h1>
          <p className="mt-1 text-sm text-muted-foreground">到点开工，事后可查；每次执行沿用当前模型、权限与审批边界。</p>
        </div>
        <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
          <p className="text-xs text-muted-foreground tabular-nums">
            {`值守中 ${counts.active} · 待确认 ${counts.pending} · 已暂停 ${counts.paused}`}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
              <RefreshCw data-icon="inline-start" />
              刷新
            </Button>
            <Button type="button" size="sm" onClick={onNewDraft}>
              <Plus data-icon="inline-start" />
              新建自动化
            </Button>
          </div>
        </div>
      </div>
      {next ? <NextShiftStrip item={next} /> : null}
    </header>
  );
}
