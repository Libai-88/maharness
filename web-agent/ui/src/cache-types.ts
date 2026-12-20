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

export interface CacheL3RunRow {
  runId: string;
  sessionId: string;
  objective: string;
  providerId: string;
  model: string;
  status: string;
  createdAt: number;
  tokensCached: number;
  tokensCacheMiss: number;
  cacheWriteTokens: number;
  cacheFeedback: { reported: number; absent: number };
  cacheGrossSaved: number;
  cacheNetSaved: number;
  cacheWritePremium: number;
  /** 该 Run 首个有反馈 LLM 请求的真实缓存读/输入 tokens */
  firstCacheRead?: number;
  firstInputTokens?: number;
}

export interface CacheFeedbackAlert {
  status: 'none' | 'ok' | 'watch' | 'alert';
  coverage: number;
  reportedRequests: number;
  absentRequests: number;
  message: string;
}

export interface CacheRateDropInsight {
  dropped: boolean;
  recentRate: number;
  previousRate: number;
  delta: number;
  changeReason?: string;
  causeLabel: string;
  summary: string;
  recentSamples: number;
  previousSamples: number;
}

export interface CacheFirstRequestInsight {
  rate: number;
  cacheRead: number;
  inputTokens: number;
  runs: number;
  summary: string;
}

export interface CacheL3Insights {
  feedback: CacheFeedbackAlert;
  rateDrop: CacheRateDropInsight;
  firstRequest?: CacheFirstRequestInsight;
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
  /** 按运行下钻：近 10 条有缓存聚合的运行，按净节省降序 */
  byRun?: CacheL3RunRow[];
  /** 运营洞察：反馈覆盖率告警 + 命中率骤降归因 */
  insights?: CacheL3Insights;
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
    explicitResources?: boolean;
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
