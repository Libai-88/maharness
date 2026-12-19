import { memo, useCallback, useMemo, useState } from 'react';
import { useFreshKeys } from '../../motion/useFreshKeys';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { RunInfo } from '../../run-api';
import type { TraceStep } from '../../types';
import TraceEmpty from './TraceEmpty';
import TraceFilterRow from './TraceFilterRow';
import TraceHead from './TraceHead';
import TraceLedger from './TraceLedger';
import TraceReadout from './TraceReadout';
import TraceSteps from './TraceSteps';
import type { TraceStats } from './trace-metrics';
import { exportTraceJsonl } from './trace-tree';
import { useTraceNow, useTraceView } from './useTracePanel';
import './trace-theme.css';

interface Props {
  run?: RunInfo | null;
  steps: TraceStep[];
  stats: TraceStats | null;
  onRefresh: () => void;
}

/** 会话右侧「运行轨迹」面板「走纸带」：标题条 + 读数窗 + 筛选索引行 + 走纸带 + 撕口导出条 */
export default memo(function TracePanel({ steps, stats, onRefresh, run }: Props) {
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const runningCount = useMemo(() => steps.filter((step) => step.status === 'running').length, [steps]);
  const now = useTraceNow(runningCount);
  const { visible, rows, maxMs } = useTraceView(steps, typeFilter, collapsed, now);
  const stepIds = useMemo(() => steps.map((step) => step.id), [steps]);
  const freshIds = useFreshKeys(stepIds);

  const toggle = useCallback((id: string) => {
    setCollapsed((current) => ({ ...current, [id]: !current[id] }));
  }, []);

  const exportVisible = useCallback(() => exportTraceJsonl(visible), [visible]);

  return (
    <div className="rt-panel">
      <TraceHead
        count={steps.length}
        showCount={Boolean(stats)}
        runningCount={runningCount}
        canExport={visible.length > 0}
        onRefresh={onRefresh}
        onExport={exportVisible}
      />
      {stats && <TraceReadout stats={stats} />}
      <TraceFilterRow
        value={typeFilter || 'all'}
        visibleCount={visible.length}
        totalCount={steps.length}
        onChange={(value) => setTypeFilter(value === 'all' ? '' : value)}
      />
      <ScrollArea data-testid="trace-scroll" className="min-h-0 flex-1">
        <div className="rt-tape">
          {run && <TraceLedger run={run} open={diagnosticsOpen} onToggle={setDiagnosticsOpen} />}
          {steps.length === 0 && <TraceEmpty pruned={!!run?.prunedAt} />}
          <TraceSteps rows={rows} collapsed={collapsed} now={now} maxMs={maxMs} onToggle={toggle} freshIds={freshIds} />
          <div className="rt-tear">
            <Button
              variant="outline"
              size="xs"
              className="rt-tear-btn"
              onClick={exportVisible}
              disabled={!visible.length}
              title="导出当前筛选结果为 JSONL 审计文件"
            >
              导出 JSONL 审计
            </Button>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
});
