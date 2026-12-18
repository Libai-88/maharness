import { useEffect, useMemo, useState } from 'react';
import type { TraceStep } from '../../types';
import { flattenTrace, maxElapsed, traceTree } from './trace-tree';

/** 运行中的秒针：只有存在 running 步骤时才每秒 tick（与旧实现一致） */
export function useTraceNow(runningCount: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!runningCount) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runningCount]);
  return now;
}

/** 视图派生：可见步骤（筛选后）、摊平后的行、本屏最大耗时 */
export function useTraceView(steps: TraceStep[], typeFilter: string, collapsed: Record<string, boolean>, now: number) {
  const tree = useMemo(() => traceTree(steps, typeFilter), [steps, typeFilter]);
  const rows = useMemo(() => flattenTrace(tree, collapsed), [tree, collapsed]);
  const maxMs = useMemo(() => maxElapsed(rows, now), [rows, now]);
  return { visible: tree.visible, rows, maxMs };
}
