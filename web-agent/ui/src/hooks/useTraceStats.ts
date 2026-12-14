import { useCallback, useEffect, useState } from 'react';
import { traceApi } from '../api';
import type { MainTab } from '../components/sidebar-tabs';

export type TraceStats = { trace: Record<string, number>; cache: Record<string, number>; l1Enabled: boolean };

/** 轨迹统计只在面板可见时轮询；关面板 = 零后台请求。 */
export function useTraceStats(traceOpen: boolean, activeTab: MainTab) {
  const [traceStats, setTraceStats] = useState<TraceStats | null>(null);
  const refresh = useCallback(() => {
    void traceApi
      .stats()
      .then(setTraceStats)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!traceOpen || activeTab !== 'chat') return;
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [traceOpen, activeTab, refresh]);

  return { traceStats, refreshTraceStats: refresh };
}
