/** ui/src/cache-types.ts —— 缓存与成本视图类型（L3 账本统计 / Trace 缓存附笺字段）。 */
export interface CacheL3ProviderRow {
  providerId: string;
  modelId: string;
  reportedRequests: number;
  absentRequests: number;
  inputTokens: number;
  readTokens: number;
  writeTokens: number;
  uncachedTokens: number;
  netSavedUsd: number;
  writePremiumUsd: number;
  actualCostUsd: number;
  baselineCostUsd: number;
}

export interface CacheL3Stats {
  hits: number;
  tokens: number;
  realHits: number;
  realTokens: number;
  realMissTokens: number;
  /** 返回了缓存字段（含 0 命中）的请求数 / 完全无缓存字段的请求数 */
  reportedRequests?: number;
  absentRequests?: number;
  inputTokens?: number;
  cacheWriteTokens?: number;
  /** 按真实缓存价核算：毛节省 / 写入溢价 / 净节省（USD） */
  grossSaved?: number;
  writePremium?: number;
  netSaved?: number;
  /** 有缓存反馈的请求占比（含 0 命中）；用于识别供应商是否回报命中 */
  feedbackCoverage?: number;
  byProvider?: CacheL3ProviderRow[];
  realRate: number;
}

export interface RuntimeCacheConfig {
  l1Threshold: number;
  l2TtlMin: number;
  warmup?: 'off' | 'light' | 'auto';
  l3?: {
    policy: 'off' | 'economy' | 'auto' | 'aggressive';
    longTtl: boolean;
    retention: boolean;
    gpt56Explicit?: boolean;
    defaultTtl: string | null;
    maxWritePremiumUsd: number | null;
  };
}

export interface CacheTraceFields {
  cacheFeedback?: 'reported' | 'absent';
  cacheWrite?: number;
  cacheNetSaved?: number;
  cacheActualCost?: number;
  cacheEpoch?: string;
  cacheChangeReason?: string;
  cacheRoutingKey?: string;
}
