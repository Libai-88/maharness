import { useCallback, useEffect, useState } from 'react';
import { getMutationToken } from '../../api';

export interface PluginStatusPayload {
  text?: string;
  detail?: string;
  connected?: boolean;
}

/** 页头状态轮询（插件声明 statusUrl 才启用；端点不可用时静默置空，不打断页面） */
export function usePluginStatus(statusUrl: string | null | undefined, statusIntervalMs: number) {
  const [status, setStatus] = useState<PluginStatusPayload | null>(null);
  const fetchStatus = useCallback(async () => {
    if (!statusUrl) return;
    try {
      const token = getMutationToken();
      const res = await fetch(statusUrl, { headers: token ? { 'x-maharness-token': token } : {} });
      if (!res.ok) throw new Error(String(res.status));
      setStatus((await res.json()) as PluginStatusPayload);
    } catch {
      setStatus(null); // 端点不可用（插件停机中）：不展示状态，不报错打断页面
    }
  }, [statusUrl]);
  useEffect(() => {
    if (!statusUrl || statusIntervalMs <= 0) return;
    void fetchStatus();
    const timer = setInterval(() => void fetchStatus(), statusIntervalMs);
    return () => clearInterval(timer);
  }, [fetchStatus, statusUrl, statusIntervalMs]);
  return status;
}
