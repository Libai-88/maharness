import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { cacheApi, statsApi } from '../../api';
import type { StatsInfo } from '../../types';
import { errorText, format } from './stats-utils';

/** 5 秒轮询统计；轮询失败保留上次读数，仅把错误交给页面提示。 */
export function useStatsData() {
  const [stats, setStats] = useState<StatsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const result = await statsApi.get();
        if (!alive) return;
        setStats(result);
        setError(null);
      } catch (err) {
        if (alive) setError(errorText(err));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const reload = useCallback(async () => {
    try {
      const result = await statsApi.get();
      setStats(result);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  const clearCache = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const result = await cacheApi.clear('all');
      setStats(await statsApi.get());
      setError(null);
      toast.success(`已清理 L1 ${format(result.removed.l1)} 条、L2 ${format(result.removed.l2)} 条`);
    } catch (err) {
      toast.error(`缓存清理失败：${errorText(err)}`);
    } finally {
      setClearing(false);
    }
  }, [clearing]);

  return { stats, error, clearing, reload, clearCache };
}
