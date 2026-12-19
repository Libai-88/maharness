/**
 * kernel/plugin-process-cache-events.ts —— 插件子进程 L3 缓存增量事件的批量回传与主进程安全落账。
 */
import type { CacheUsageMeta, CacheWriteByTtl } from './cache-types';
import type { CacheIpcEvent, HostToParent } from './plugin-process-protocol';

export interface CacheEventSink {
  recordProviderCacheHit(hitTokens: number, missTokens: number, meta?: CacheUsageMeta): void;
  recordPrefixRepeat(tokens: number): void;
  recordSavedCost(cost: number): void;
}

/** 子进程侧：同一微任务批次内的缓存事件合并为一次 IPC 回传。 */
export function createCacheEventQueue(send: (message: HostToParent) => void): (event: CacheIpcEvent) => void {
  let queue: CacheIpcEvent[] = [];
  let scheduled = false;
  const flush = (): void => {
    scheduled = false;
    if (!queue.length) return;
    const events = queue;
    queue = [];
    send({ type: 'cache-event', events });
  };
  return (event) => {
    queue.push(event);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  };
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function nonNegativeOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function textField(m: Record<string, unknown>, key: string): string | undefined {
  const value = m[key];
  return typeof value === 'string' && value ? value : undefined;
}

function safeWriteByTtl(raw: unknown): CacheWriteByTtl | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const byTtl: CacheWriteByTtl = {};
  for (const ttl of ['5m', '30m', '1h', '12h'] as const) {
    const value = nonNegativeOrUndefined((raw as Record<string, unknown>)[ttl]);
    if (value !== undefined && value > 0) byTtl[ttl] = value;
  }
  return Object.keys(byTtl).length ? byTtl : undefined;
}

function safeCacheMeta(raw: unknown): CacheUsageMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const meta: CacheUsageMeta = {};
  const providerId = textField(m, 'providerId');
  const modelId = textField(m, 'modelId');
  const dialect = textField(m, 'dialect');
  if (providerId) meta.providerId = providerId;
  if (modelId) meta.modelId = modelId;
  if (dialect) meta.dialect = dialect;
  if (m.feedback === 'reported' || m.feedback === 'absent') meta.feedback = m.feedback;
  for (const key of [
    'inputTokens',
    'uncachedInput',
    'cacheWrite',
    'netSavedUsd',
    'writePremiumUsd',
    'actualCostUsd',
    'baselineCostUsd',
    'savedCostUsd',
  ] as const) {
    const value = nonNegativeOrUndefined(m[key]);
    if (value !== undefined) meta[key] = value;
  }
  const cacheWriteByTtl = safeWriteByTtl(m.cacheWriteByTtl);
  if (cacheWriteByTtl) meta.cacheWriteByTtl = cacheWriteByTtl;
  return meta;
}

/** 主进程侧：校验并重建子进程回传的缓存事件，写入主账本。 */
export function applyCacheIpcEvents(cache: CacheEventSink | undefined, events: unknown): void {
  if (!cache || !Array.isArray(events)) return;
  for (const event of events as CacheIpcEvent[]) {
    if (!event || typeof event !== 'object') continue;
    if (event.kind === 'usage') {
      cache.recordProviderCacheHit(nonNegative(event.hitTokens), nonNegative(event.missTokens), safeCacheMeta(event.meta));
    } else if (event.kind === 'prefix') {
      cache.recordPrefixRepeat(nonNegative(event.tokens));
    } else if (event.kind === 'saved') {
      cache.recordSavedCost(nonNegative(event.cost));
    }
  }
}
