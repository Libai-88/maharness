/**
 * kernel/cache-ledger.ts —— L3 prompt 缓存账本（按线路/模型对账 + 持久化水合）。
 * 状态挂在 Cache 实例的 WeakMap 上，Cache 只保留极薄委托；避免把 Cache 主文件撑爆复杂度预算。
 */
import type { CacheStats, CacheTtl, CacheUsageMeta, CacheWriteByTtl, ProviderCacheStats } from './types';

const providerLedgers = new WeakMap<object, Map<string, ProviderCacheStats>>();

function providersOf(owner: object): Map<string, ProviderCacheStats> {
  let map = providerLedgers.get(owner);
  if (!map) {
    map = new Map<string, ProviderCacheStats>();
    providerLedgers.set(owner, map);
  }
  return map;
}

/** L3 计数器的初始形状（含新增账本口径字段，全部归零）。 */
export function createCacheCounter(): CacheStats {
  return {
    l2Hits: 0,
    l2Misses: 0,
    l1Hits: 0,
    l1Misses: 0,
    l3Hits: 0,
    l3Tokens: 0,
    l3RealHits: 0,
    l3RealTokens: 0,
    l3RealMissTokens: 0,
    savedCost: 0,
    l3ReportedRequests: 0,
    l3AbsentRequests: 0,
    l3InputTokens: 0,
    l3CacheWriteTokens: 0,
    l3GrossSaved: 0,
    l3WritePremium: 0,
    l3NetSaved: 0,
  };
}

/** 持久化快照：counter（去掉派生 byProvider）+ 按线路行。 */
export function serializeL3Ledger(owner: object, counter: CacheStats): { counter: Partial<CacheStats>; byProvider: ProviderCacheStats[] } {
  return { counter: { ...counter, byProvider: undefined }, byProvider: [...providersOf(owner).values()] };
}

export interface PersistedL3 {
  counter?: Partial<CacheStats>;
  byProvider?: ProviderCacheStats[];
}

const PERSISTED_COUNTER_KEYS = Object.keys(createCacheCounter()) as (keyof CacheStats)[];

/** 持久化行的数值清洗：与 counter 同口径，只接受有限非负数字（负数/NaN/Infinity 归零）。 */
const tally = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

function normalizeProviderRow(item: ProviderCacheStats): ProviderCacheStats {
  const byTtl = item.writeByTtl
    ? (Object.fromEntries(Object.entries(item.writeByTtl).filter(([, n]) => tally(n) === n)) as CacheWriteByTtl)
    : undefined;
  return {
    providerId: item.providerId,
    modelId: item.modelId,
    reportedRequests: tally(item.reportedRequests),
    absentRequests: tally(item.absentRequests),
    inputTokens: tally(item.inputTokens),
    readTokens: tally(item.readTokens),
    writeTokens: tally(item.writeTokens),
    uncachedTokens: tally(item.uncachedTokens),
    ...(byTtl ? { writeByTtl: byTtl } : {}),
    netSavedUsd: tally(item.netSavedUsd),
    writePremiumUsd: tally(item.writePremiumUsd),
    actualCostUsd: tally(item.actualCostUsd),
    baselineCostUsd: tally(item.baselineCostUsd),
  };
}

/** 启动加载：只接受有限非负数字与合法线路行，忽略未知字段。 */
export function hydrateL3Ledger(owner: object, counter: CacheStats, l3: PersistedL3 | undefined): void {
  if (l3?.counter && typeof l3.counter === 'object') {
    for (const key of PERSISTED_COUNTER_KEYS) {
      const value = l3.counter[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        (counter as unknown as Record<string, number>)[String(key)] = value;
      }
    }
  }
  if (!Array.isArray(l3?.byProvider)) return;
  const map = providersOf(owner);
  for (const item of l3.byProvider) {
    if (!item || typeof item.providerId !== 'string' || typeof item.modelId !== 'string') continue;
    map.set(`${item.providerId}/${item.modelId}`, normalizeProviderRow(item));
  }
}

interface ProviderSample {
  hit: number;
  absent: boolean;
  inputTokens: number;
  uncached: number;
  write: number;
}

function bumpProvider(owner: object, meta: CacheUsageMeta | undefined, sample: ProviderSample): void {
  if (!meta?.providerId || !meta.modelId) return;
  const map = providersOf(owner);
  const key = `${meta.providerId}/${meta.modelId}`;
  let row = map.get(key);
  if (!row) {
    row = {
      providerId: meta.providerId,
      modelId: meta.modelId,
      reportedRequests: 0,
      absentRequests: 0,
      inputTokens: 0,
      readTokens: 0,
      writeTokens: 0,
      uncachedTokens: 0,
      netSavedUsd: 0,
      writePremiumUsd: 0,
      actualCostUsd: 0,
      baselineCostUsd: 0,
    };
    map.set(key, row);
  }
  if (sample.absent) {
    row.absentRequests++;
    return;
  }
  row.reportedRequests++;
  row.inputTokens += sample.inputTokens;
  row.readTokens += sample.hit;
  row.writeTokens += sample.write;
  row.uncachedTokens += sample.uncached;
  mergeWriteByTtl(row, meta.cacheWriteByTtl, sample.write);
  row.netSavedUsd += meta.netSavedUsd ?? 0;
  row.writePremiumUsd += meta.writePremiumUsd ?? 0;
  row.actualCostUsd += meta.actualCostUsd ?? 0;
  row.baselineCostUsd += meta.baselineCostUsd ?? 0;
}

function mergeWriteByTtl(row: ProviderCacheStats, byTtl: CacheWriteByTtl | undefined, write: number): void {
  if (!byTtl || write <= 0) return;
  const merged: CacheWriteByTtl = { ...(row.writeByTtl ?? {}) };
  for (const ttl of Object.keys(byTtl) as CacheTtl[]) {
    const n = byTtl[ttl];
    if (typeof n === 'number' && n > 0) merged[ttl] = (merged[ttl] ?? 0) + n;
  }
  row.writeByTtl = merged;
}

function applyCostAggregates(counter: CacheStats, meta: CacheUsageMeta | undefined): void {
  if (!meta) return;
  if (meta.savedCostUsd !== undefined && meta.savedCostUsd > 0) counter.savedCost += meta.savedCostUsd;
  if (meta.savedCostUsd !== undefined) counter.l3GrossSaved = (counter.l3GrossSaved ?? 0) + meta.savedCostUsd;
  if (meta.writePremiumUsd !== undefined) counter.l3WritePremium = (counter.l3WritePremium ?? 0) + meta.writePremiumUsd;
  if (meta.netSavedUsd !== undefined) counter.l3NetSaved = (counter.l3NetSaved ?? 0) + meta.netSavedUsd;
}

function applyReported(owner: object, counter: CacheStats, hit: number, miss: number, meta: CacheUsageMeta | undefined): void {
  if (hit > 0) counter.l3RealHits++;
  if (hit > 0) counter.l3RealTokens += hit;
  if (miss > 0) counter.l3RealMissTokens += miss;
  // 有缓存反馈字段（含 0 命中）就进入真实统计分母；兼容旧的 2 参调用按 reported 处理。
  counter.l3ReportedRequests = (counter.l3ReportedRequests ?? 0) + 1;
  const write = meta?.cacheWrite && meta.cacheWrite > 0 ? meta.cacheWrite : 0;
  const inputTokens = meta?.inputTokens ?? hit + miss;
  const uncached = meta?.uncachedInput ?? Math.max(0, miss - write);
  counter.l3InputTokens = (counter.l3InputTokens ?? 0) + inputTokens;
  counter.l3CacheWriteTokens = (counter.l3CacheWriteTokens ?? 0) + write;
  applyCostAggregates(counter, meta);
  bumpProvider(owner, meta, { hit, absent: false, inputTokens, uncached, write });
}

/** 记一次 provider 缓存反馈：absent 只记无反馈；reported 无论 0 命中都进入分母。 */
export function recordCacheHit(owner: object, counter: CacheStats, hitTokens: number, missTokens: number, meta?: CacheUsageMeta): void {
  const hit = Number.isFinite(hitTokens) && hitTokens > 0 ? hitTokens : 0;
  const miss = Number.isFinite(missTokens) && missTokens > 0 ? missTokens : 0;
  if ((meta?.feedback ?? 'reported') === 'absent') {
    counter.l3AbsentRequests = (counter.l3AbsentRequests ?? 0) + 1;
    bumpProvider(owner, meta, { hit: 0, absent: true, inputTokens: 0, uncached: 0, write: 0 });
    return;
  }
  applyReported(owner, counter, hit, miss, meta);
}

/** 按线路对账快照：深拷贝 writeByTtl，按输入量降序。 */
export function snapshotL3Providers(owner: object): ProviderCacheStats[] {
  return [...providersOf(owner).values()]
    .map((row) => ({ ...row, ...(row.writeByTtl ? { writeByTtl: { ...row.writeByTtl } } : {}) }))
    .sort((a, b) => b.inputTokens - a.inputTokens);
}

/** 租户可见性：显式租户只能读同租户条目；default 额外兼容旧的无租户全局条目。 */
export function tenantEntryVisible(entryTenant: string | undefined, tenantId: string | undefined): boolean {
  return !tenantId || entryTenant === tenantId || (tenantId === 'default' && entryTenant === undefined);
}

/** 条目独立键：租户与 scope 都参与键空间，同一问题的全局答案与会话自产答案并存不互相覆盖。 */
export function l1EntryKey(promptKey: string, norm: string, tenantId?: string, scope?: string): string {
  const base = tenantId ? `${promptKey}|tenant:${tenantId}|${norm}` : `${promptKey}|${norm}`;
  return scope ? `${base}|scope:${scope}` : base;
}

/** 动作方向集合完全一致（类别和数量都相同），用于 L1 命中前防读/写等相反任务串答案。 */
export function sameActionSet(actions: readonly string[], query: ReadonlySet<string>): boolean {
  const set = new Set(actions);
  return set.size === query.size && [...query].every((action) => set.has(action));
}

/** 超出容量时从 Map 队首淘汰最旧条目；命中/写入前通过 delete+set 维持 LRU 顺序。 */
export function trimOldest<K, V>(map: Map<K, V>, max: number): boolean {
  let trimmed = false;
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    trimmed = true;
  }
  return trimmed;
}
