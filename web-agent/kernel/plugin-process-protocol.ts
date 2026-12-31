import type { CacheUsageMeta, CacheWriteByTtl } from './cache-types';
import type { ToolDef, ToolResult } from './types';

/** 子进程→主进程的 L3 缓存账本增量事件（批量回传，不共享数据库）。 */
export type CacheIpcEvent =
  | { kind: 'usage'; hitTokens: number; missTokens: number; meta?: CacheUsageMeta }
  | { kind: 'prefix'; tokens: number }
  | { kind: 'saved'; cost: number };

/** 子进程可序列化的工具描述：函数字段不跨界。 */
export type ProcessToolDescriptor = Omit<ToolDef, 'handler' | 'assessApproval' | 'executionTimeoutMs'>;

export interface ProcessCallContext {
  runId?: string;
  parentRunId?: string;
  authorization?: import('./run').RunAuthorization;
  remainingBudget?: number;
  traceId?: string;
  turn: number;
  sessionId?: string;
  tenantId?: string;
  stepId?: string;
  sandboxRoot: string;
  approved?: boolean;
  approvalId?: string;
  policyApproved?: boolean;
  model?: string;
  providerId?: string;
}

export type ParentToHost =
  | {
      type: 'load';
      pluginId: string;
      entry: string;
      loadDir: string;
      storageDir: string;
      config: Record<string, unknown>;
      env: Record<string, string | undefined>;
      limits: { maxStorageBytes?: number; maxStorageFiles?: number };
      runtime?: {
        network?: 'none' | 'allowlist' | 'full';
        networkAllowlist?: string[];
        filesystem?: 'none' | 'storage' | 'sandbox' | 'full';
        sandboxRoot?: string;
      };
    }
  | { type: 'start' }
  | { type: 'stop'; reason?: string }
  | { type: 'call'; id: number; tool: string; args: unknown; context: ProcessCallContext }
  | { type: 'abort'; id: number }
  | { type: 'event'; token: number; event: { type: string; data?: unknown; ts?: number; traceId?: string } }
  | { type: 'unsubscribe'; token: number };

export type HostToParent =
  | { type: 'register'; tool: ProcessToolDescriptor }
  | { type: 'unregister'; name: string }
  | { type: 'ready'; tools: ProcessToolDescriptor[] }
  | { type: 'started' }
  | { type: 'stopped' }
  | { type: 'result'; id: number; result: ToolResult }
  | { type: 'error'; id: number; error: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error' | 'debug'; message: string; meta?: unknown }
  | { type: 'outbound'; record: { kind: 'file' | 'http' | 'db' | 'proc'; detail: string; compensable?: boolean } }
  | { type: 'subscribe'; token: number; event: string; priority?: number }
  | { type: 'unsubscribe'; token: number }
  | { type: 'emit'; event: { type: string; data?: unknown; ts?: number; traceId?: string } }
  | { type: 'cache-event'; events: CacheIpcEvent[] }
  | { type: 'fatal'; error: string };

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

const ENV_ALLOWLIST = new Set([
  'path',
  'pathext',
  'comspec',
  'systemroot',
  'windir',
  'systemdrive',
  'home',
  'userprofile',
  'homedrive',
  'homepage',
  'temp',
  'tmp',
  'appdata',
  'localappdata',
  'allusersprofile',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  'lang',
  'lc_all',
  'tz',
  'term',
  'terminfo',
]);

export function buildProcessEnv(
  parentEnv: Record<string, string | undefined> = process.env,
  extra: Record<string, string> = {},
): Record<string, string> {
  const picked: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (!ENV_ALLOWLIST.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    picked[key] = value;
  }
  return { ...picked, ...extra };
}
