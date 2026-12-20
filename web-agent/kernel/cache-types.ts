/**
 * kernel/cache-types.ts —— 三层缓存账本与 prompt 缓存策略类型（由 kernel/types.ts 统一再导出）。
 */

export type CacheTtl = '5m' | '30m' | '1h' | '12h';
export type CacheWriteByTtl = Partial<Record<CacheTtl, number>>;
export type CacheFeedback = 'reported' | 'absent';
export type CacheMechanism = 'automatic' | 'breakpoint' | 'explicit-resource' | 'none';

export interface CacheUsageMeta {
  providerId?: string;
  modelId?: string;
  feedback?: CacheFeedback;
  inputTokens?: number;
  uncachedInput?: number;
  cacheWrite?: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  /** 真实缓存价核算的净节省（USD） */
  netSavedUsd?: number;
  /** 写入/存储相对不缓存的额外成本（USD） */
  writePremiumUsd?: number;
  actualCostUsd?: number;
  baselineCostUsd?: number;
  /** 毛节省（USD），兼容旧 savedCost 展示 */
  savedCostUsd?: number;
  dialect?: string;
}

export interface ProviderCacheStats {
  providerId: string;
  modelId: string;
  reportedRequests: number;
  absentRequests: number;
  inputTokens: number;
  readTokens: number;
  writeTokens: number;
  uncachedTokens: number;
  writeByTtl?: CacheWriteByTtl;
  netSavedUsd: number;
  writePremiumUsd: number;
  actualCostUsd: number;
  baselineCostUsd: number;
}

/** 单次模型调用的用量输入（与 LLM usage chunk 结构兼容，避免 kernel 内部循环类型依赖）。 */
export interface CacheUsageInput {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  cacheFeedback?: CacheFeedback;
  estimated?: boolean;
  incomplete?: boolean;
}

/** 单次模型调用的真实用量结算结果（core 注入，供 ModelCallRecord/预算入账）。 */
export interface CacheUsageSettlement {
  cost: number;
  feedback: CacheFeedback;
  grossSaved?: number;
  netSaved?: number;
  writePremium?: number;
  baselineCost?: number;
}

export interface ChatCachePlan {
  prefixFingerprint?: string;
  epoch?: string;
  changeReason?: string;
  routingKey?: string;
  /** Prompt 缓存谱系（routing key / epoch 的稳定归属，不随前缀指纹变化） */
  lineage?: string;
  ttl?: CacheTtl;
  anthropicMode?: 'top-level' | 'explicit' | 'none';
  gpt56Options?: boolean;
  /** GPT-5.6+ prompt_cache_options.mode='explicit'（关闭默认隐式断点，需显式开启并经验证） */
  gpt56Explicit?: boolean;
  /** 显式缓存资源开关：Gemini cachedContents / Qwen / Kimi 请求内断点（默认关闭） */
  explicitResource?: boolean;
  explicitFamily?: 'gemini' | 'qwen' | 'kimi';
  /** 显式资源会话作用域 key（由 provider/model/session/prefix 哈希生成，不入 trace） */
  explicitScopeKey?: string;
  /** 运行时 acquire 得到的远程资源 id（仅 Gemini 使用，不持久化） */
  explicitResourceId?: string;
  promptCacheKey?: boolean;
  retention?: 'in_memory' | '24h';
  breakpoints?: number;
  estimatedPrefixTokens?: number;
  disabledHints?: string[];
}

/** 单模型缓存画像覆盖字段（ModelCapability 可配置）。 */
export interface CacheCapabilityOverride {
  cacheMechanism?: CacheMechanism;
  cacheMinPrefixTokens?: number;
  cacheReadMultiplier?: number;
  cacheWriteMultipliers?: CacheWriteByTtl;
  cacheDefaultTtl?: CacheTtl;
  cacheUsageDialect?: string;
  /** 自定义 usage 缓存字段路径（长尾网关），例如 ["usage.prompt_tokens_details.cached_tokens"] */
  cacheUsagePaths?: string[];
  /** 关闭某类缓存请求提示（兼容性降级） */
  cacheHintsDisabled?: string[];
}

/** TraceStep 上的缓存诊断字段。 */
export interface TraceCacheMeta {
  cacheFeedback?: CacheFeedback;
  cacheWrite?: number;
  cacheNetSaved?: number;
  cacheActualCost?: number;
  cachePrefixFingerprint?: string;
  cacheEpoch?: string;
  cacheChangeReason?: string;
  cacheRoutingKey?: string;
}

export interface CacheStats {
  l2Hits: number;
  l2Misses: number;
  l1Hits: number;
  l1Misses: number;
  /** L3 前缀复用（本地估算口径）：相邻 LLM 调用公共前缀的 token 数——无 provider 反馈时的降级度量 */
  l3Hits: number;
  l3Tokens: number;
  /** L3 前缀缓存（真实口径）：provider usage 确认的缓存命中 token 数。
   *  真实命中率 = l3RealTokens / (l3RealTokens + l3RealMissTokens)；
   *  与估算口径(l3Tokens)的差距 = provider TTL 过期 / 路由抖动 / 不支持缓存 造成的损耗。 */
  l3RealHits: number;
  l3RealTokens: number;
  l3RealMissTokens: number;
  savedCost: number;
  /** 返回了缓存字段（含 0 命中）的调用数 / 未返回任何缓存字段的调用数 */
  l3ReportedRequests?: number;
  l3AbsentRequests?: number;
  l3InputTokens?: number;
  l3CacheWriteTokens?: number;
  /** 真实缓存价核算的毛节省 / 写入溢价 / 净节省（USD） */
  l3GrossSaved?: number;
  l3WritePremium?: number;
  l3NetSaved?: number;
  byProvider?: ProviderCacheStats[];
}
