// ui/src/components/settings/local-engines/useLocalEngines.ts —— 读取与保存本地引擎配置。
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { LocalEngineConfigWire, LocalEnginesResponse } from '../../../generated/contracts';
import { localEnginesApi } from '../../../local-engines-api';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeResponse(raw: LocalEnginesResponse): LocalEnginesResponse {
  if (!raw || !Array.isArray(raw.engines)) throw new Error('本地引擎接口返回格式无效');
  const engines = raw.engines;
  return {
    revision: typeof raw.revision === 'string' ? raw.revision : 'unversioned',
    engines,
    errors: Array.isArray(raw.errors) ? raw.errors : [],
    enabled: typeof raw.enabled === 'number' ? raw.enabled : engines.filter((engine) => engine.enabled).length,
    writable: typeof raw.writable === 'number' ? raw.writable : engines.filter((engine) => engine.enabled && engine.allowWrite).length,
  };
}

function localResponse(revision: string, engines: LocalEngineConfigWire[]): LocalEnginesResponse {
  return {
    revision,
    engines: engines.map((engine) => ({ ...engine })),
    errors: [],
    enabled: engines.filter((engine) => engine.enabled).length,
    writable: engines.filter((engine) => engine.enabled && engine.allowWrite).length,
  };
}

async function saveEngines(data: LocalEnginesResponse, engines: LocalEngineConfigWire[]): Promise<LocalEnginesResponse> {
  const saved = await localEnginesApi.save(data.revision, engines);
  try {
    return normalizeResponse(await localEnginesApi.get());
  } catch {
    return localResponse(saved.revision, engines);
  }
}

export function useLocalEngines() {
  const [data, setData] = useState<LocalEnginesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(normalizeResponse(await localEnginesApi.get()));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const persist = useCallback(
    async (engines: LocalEngineConfigWire[], message: string): Promise<boolean> => {
      if (!data) return false;
      setBusy(true);
      setError('');
      try {
        setData(await saveEngines(data, engines));
        toast.success(message);
        return true;
      } catch (caught) {
        const text = errorText(caught);
        setError(text);
        toast.error(text);
        try {
          setData(normalizeResponse(await localEnginesApi.get()));
        } catch {
          /* 保留原列表，方便用户重试 */
        }
        return false;
      } finally {
        setBusy(false);
      }
    },
    [data],
  );

  return { data, loading, busy, error, refresh, persist };
}
