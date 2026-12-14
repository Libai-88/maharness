import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, subscribeEvents } from '../../api';
import type { Row } from './types';

/** 个人事项的数据源：首屏加载、事件订阅与回到前台时的轻量刷新 */
export function useItemsData() {
  const [items, setItems] = useState<Row[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const value = await api<{ items: Row[]; projects: { id: string; name: string }[] }>('/api/items');
      setItems(value.items);
      setProjects(value.projects);
      setError('');
      setLoaded(true);
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const stop = subscribeEvents((event) => {
      if (event.type === 'items.updated') void load();
    });
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    const visible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load]);
  return { items, projects, error, loaded, load };
}

/** 串行化写操作：同一时刻只允许一个变更，成功后统一重载 */
export function useItemsMutation(load: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const mutate = async (fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      toast.error(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, setBusy, mutate };
}
