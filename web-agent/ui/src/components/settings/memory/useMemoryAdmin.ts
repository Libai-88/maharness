import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryBlockWire, MemoryConflictItemWire, MemoryFactFilterWire, MemoryListResponse } from '@/generated/contracts';
import { memoryApi } from '@/memory-api';

export function memoryErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '操作失败，请稍后重试';
}

function useMemoryLoader() {
  const [data, setData] = useState<MemoryListResponse | null>(null);
  const [blocks, setBlocks] = useState<MemoryBlockWire[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflictItemWire[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async (q: string, f: MemoryFactFilterWire, silent = false) => {
    const current = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const [list, blockList, conflictList] = await Promise.all([
        memoryApi.list({ q, filter: f }),
        memoryApi.listBlocks(),
        memoryApi.listConflicts(),
      ]);
      if (current !== seq.current) return;
      if (!list || !Array.isArray(list.facts) || !list.stats || !Array.isArray(blockList?.blocks)) {
        throw new Error('记忆数据返回格式异常');
      }
      setData(list);
      setBlocks(blockList.blocks);
      setConflicts(Array.isArray(conflictList?.conflicts) ? conflictList.conflicts : []);
      setError(null);
    } catch (err) {
      if (current === seq.current) setError(memoryErrorMessage(err));
    } finally {
      if (current === seq.current) setLoading(false);
    }
  }, []);

  return { data, blocks, conflicts, loading, error, setError, load };
}

function useMemoryFilters(load: (q: string, f: MemoryFactFilterWire, silent?: boolean) => Promise<void>) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MemoryFactFilterWire>('all');
  const queryRef = useRef(query);
  const filterRef = useRef(filter);
  const firstLoad = useRef(true);
  queryRef.current = query;
  filterRef.current = filter;

  useEffect(() => {
    const delay = firstLoad.current ? 0 : 200;
    firstLoad.current = false;
    const timer = setTimeout(() => void load(query, filter), delay);
    return () => clearTimeout(timer);
  }, [query, filter, load]);

  const reload = useCallback(() => load(queryRef.current, filterRef.current, true), [load]);
  return { query, setQuery, filter, setFilter, reload };
}

function useMemoryRunner(reload: () => Promise<void>, setError: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      try {
        await action();
        await reload();
        return true;
      } catch (err) {
        setError(memoryErrorMessage(err));
        return false;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [reload, setError],
  );
  return { busy, run };
}

export function useMemoryAdmin() {
  const loader = useMemoryLoader();
  const filters = useMemoryFilters(loader.load);
  const runner = useMemoryRunner(filters.reload, loader.setError);
  return {
    data: loader.data,
    blocks: loader.blocks,
    conflicts: loader.conflicts,
    loading: loader.loading,
    error: loader.error,
    setError: loader.setError,
    query: filters.query,
    setQuery: filters.setQuery,
    filter: filters.filter,
    setFilter: filters.setFilter,
    busy: runner.busy,
    run: runner.run,
    reload: filters.reload,
  };
}

export type MemoryAdminState = ReturnType<typeof useMemoryAdmin>;
