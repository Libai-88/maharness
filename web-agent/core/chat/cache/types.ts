/**
 * core/chat/cache/types.ts —— 缓存适配层公共类型（纯类型，无运行时依赖）。
 * 统一描述 provider 缓存能力、usage 账本与请求计划，供 adapter / pricing / policy 共用。
 */
import type { CacheFeedback, CacheTtl, CacheWriteByTtl } from '../../../kernel/plugin-api';

export type { CacheFeedback, CacheTtl, CacheWriteByTtl };

export type CacheMechanism = 'automatic' | 'breakpoint' | 'explicit-resource' | 'none';

export interface CacheHintFlags {
  /** 发送稳定 prompt_cache_key（OpenAI/xAI/Mistral/已知网关） */
  promptCacheKey?: boolean;
  /** 支持 prompt_cache_retention（如 "24h"），默认不开启 */
  retention?: boolean;
  /** GPT-5.6+ prompt_cache_options / breakpoint 能力 */
  gpt56Options?: boolean;
  /** Anthropic cache_control 形态 */
  anthropicCacheControl?: 'top-level' | 'explicit' | 'both';
}

export interface CacheProfile {
  family: string;
  mechanism: CacheMechanism;
  hints: CacheHintFlags;
  minPrefixTokens: number;
  maxBreakpoints?: number;
  ttlOptions: CacheTtl[];
  defaultTtl: CacheTtl;
  pricing: {
    readMultiplier: number;
    writeMultipliers: Partial<Record<CacheTtl, number>>;
    storagePerMTokHour?: number;
    confidence: 'profile' | 'model' | 'unknown';
  };
  usageDialect: string;
  explicitResource?: boolean;
}

export interface CacheProfileOverride {
  mechanism?: CacheMechanism;
  hints?: CacheHintFlags;
  minPrefixTokens?: number;
  maxBreakpoints?: number;
  ttlOptions?: CacheTtl[];
  defaultTtl?: CacheTtl;
  readMultiplier?: number;
  writeMultipliers?: Partial<Record<CacheTtl, number>>;
  storagePerMTokHour?: number;
  usageDialect?: string;
  explicitResource?: boolean;
}

export interface NormalizedUsageDetailed {
  input: number;
  output: number;
  /** 向后兼容字段：仅当供应商报告了 read 字段时才有值（0 合法） */
  cachedInput?: number;
  /** 未命中（含缓存写入） = input - cachedInput（保持旧不变量） */
  missInput?: number;
  /** 仅诊断/旧字段：供应商报告的写入 token 数（>0 时出现） */
  cacheWrite?: number;
  cacheRead: number;
  uncachedInput: number;
  cacheWriteTotal: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  cacheFeedback: CacheFeedback;
  cacheDialect: string;
  incomplete?: boolean;
}

export interface UsageNormalizeOptions {
  /** 供应商自定义 usage 字段路径，如 ["usage.prompt_tokens_details.cached_tokens"] */
  customPaths?: string[];
  /** 强制使用的方言（默认自动探测） */
  dialect?: string;
}

export interface CacheRequestPlan {
  prefixFingerprint?: string;
  epoch?: string;
  changeReason?: string;
  /** 稳定路由亲和 key（OpenAI prompt_cache_key 等） */
  routingKey?: string;
  /** Prompt 缓存谱系：routing key / epoch 的稳定归属 */
  lineage?: string;
  /** 当前请求计划使用的 TTL；Anthropic / GPT-5.6+ 消费 */
  ttl?: CacheTtl;
  /** Anthropic 顶层自动缓存 / 显式断点 / 关闭 */
  anthropicMode?: 'top-level' | 'explicit' | 'none';
  /** GPT-5.6+ prompt_cache_options 是否启用 */
  gpt56Options?: boolean;
  /** GPT-5.6+ 显式模式：在 prompt_cache_options 中附带 mode:'explicit' */
  gpt56Explicit?: boolean;
  /** 显式缓存资源开关与运行时字段 */
  explicitResource?: boolean;
  explicitFamily?: 'gemini' | 'qwen' | 'kimi';
  explicitScopeKey?: string;
  explicitResourceId?: string;
  /** 是否允许发送 prompt_cache_key */
  promptCacheKey?: boolean;
  /** prompt_cache_retention 值（仅在 profile 允许且配置开启时出现） */
  retention?: 'in_memory' | '24h';
  /** 显式断点数量（Anthropic / GPT-5.6+；≤4） */
  breakpoints?: number;
  /** 可缓存前缀 token 估算 */
  estimatedPrefixTokens?: number;
  /** 被兼容性降级关闭的提示字段 */
  disabledHints?: string[];
}

export interface CachePriceBreakdown {
  inputPrice: number;
  outputPrice: number;
  uncachedCost: number;
  readCost: number;
  writeCost: number;
  storageCost: number;
  outputCost: number;
  actualCost: number;
  baselineCost: number;
  /** 相对全价输入的毛节省（未扣写入溢价/存储费） */
  grossSaved: number;
  /** 相对“不写缓存、全按未缓存输入计费”的额外写入/存储成本 */
  writePremium: number;
  /** 净节省 = baselineCost - actualCost */
  netSaved: number;
}

export interface CacheUsageMeta {
  providerId?: string;
  modelId?: string;
  feedback?: CacheFeedback;
  inputTokens?: number;
  uncachedInput?: number;
  cacheWrite?: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  /** 本次调用按真实缓存价计算的净节省（USD） */
  netSavedUsd?: number;
  /** 写入/存储相对不缓存的溢价（USD，可为负？保持 ≥0 语义） */
  writePremiumUsd?: number;
  /** 本次调用实际成本 / 全价基线成本（USD） */
  actualCostUsd?: number;
  baselineCostUsd?: number;
  /** 毛节省（USD），用于兼容旧 savedCost 口径 */
  savedCostUsd?: number;
  dialect?: string;
}
