import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cacheHintsApi } from '../../cache-admin-api';
import type { CacheHintRouteInfo } from '../../types';

function remainingLabel(ms: number): string {
  if (ms >= 3_600_000) return `${Math.max(1, Math.round(ms / 3_600_000))} 小时`;
  return `${Math.max(1, Math.round(ms / 60_000))} 分钟`;
}

function useCacheHints() {
  const [hints, setHints] = useState<CacheHintRouteInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await cacheHintsApi.list();
      setHints(Array.isArray(result.hints) ? result.hints : []);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const clear = async (providerId?: string, model?: string) => {
    setBusy(true);
    setError('');
    try {
      const result = await cacheHintsApi.clear(providerId, model);
      setHints(Array.isArray(result.hints) ? result.hints : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { hints, busy, error, loaded, load, clear };
}

function HintRow({ route, busy, onClear }: { route: CacheHintRouteInfo; busy: boolean; onClear: () => void }) {
  return (
    <div className="settings-cache-hint-row">
      <div>
        <strong>
          {route.providerId}@{route.model || '默认'}
        </strong>
        <span className="settings-cache-hint-meta">
          已停用 {route.hints.join('、')} · {remainingLabel(route.expiresInMs)}后过期
        </span>
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={onClear}>
        清除
      </Button>
    </div>
  );
}

/** 400 降级记忆观测与手动清除：展示当前被记住的 provider|model 路由。 */
export default function CacheHintsPanel() {
  const { hints, busy, error, loaded, load, clear } = useCacheHints();
  return (
    <details className="settings-cache-advanced">
      <summary>自动降级记忆 {hints.length > 0 ? `（${hints.length} 条）` : '（空）'}</summary>
      {error && <p className="settings-cache-error">{error}</p>}
      {loaded && hints.length === 0 && (
        <p className="settings-cache-hint">暂无被记住的降级路由；网关拒绝缓存字段后会自动记录并在这里显示。</p>
      )}
      {hints.length > 0 && (
        <div className="settings-cache-hints">
          {hints.map((route) => (
            <HintRow key={route.routeKey} route={route} busy={busy} onClear={() => void clear(route.providerId, route.model)} />
          ))}
          <div className="settings-cache-actions">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void clear()}>
              全部清除
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>
              刷新
            </Button>
          </div>
        </div>
      )}
    </details>
  );
}
