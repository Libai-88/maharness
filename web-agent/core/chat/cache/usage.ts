/**
 * core/chat/cache/usage.ts —— 全供应商 usage 方言归一化入口。
 *
 * 核心不变量（reported 时）：
 *   uncachedInput + cacheRead + cacheWriteTotal === input（总输入）
 *   missInput = uncachedInput + cacheWriteTotal（保持旧口径：cacheRead + missInput === input）
 *
 * 内置适配器（OpenAI/DeepSeek/Anthropic/Kimi/Gemini/Bedrock/自定义路径）位于 usage-vendors.ts；
 * 旧 normalizeUsage 继续返回旧形状，避免破坏既有契约与测试。
 */
import type { CacheWriteByTtl } from '../../../kernel/plugin-api';
import type { NormalizedUsageDetailed, UsageNormalizeOptions } from './types';
import { normalizeVendorUsage, readUsageBase } from './usage-vendors';

type Raw = Record<string, unknown>;

/**
 * 详细归一化：返回账本所需的完整拆分。
 * 未识别任何缓存字段时 feedback='absent'，绝不当成 0 命中。
 */
export function normalizeUsageDetailed(rawInput: Raw, options: UsageNormalizeOptions = {}): NormalizedUsageDetailed {
  const { raw, promptTokens, baseInput, output, incomplete } = readUsageBase(rawInput);
  // 用户显式配置的映射优先于内置启发式，便于纠正长尾网关的非标准字段语义。
  return normalizeVendorUsage(raw, promptTokens, baseInput, output, incomplete, options.customPaths, options.dialect?.toLowerCase());
}

/** 旧契约包装：只返回旧字段，保持 deepEqual 兼容。 */
export function normalizeLegacyUsage(raw: Raw): {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  incomplete?: boolean;
} {
  const detailed = normalizeUsageDetailed(raw);
  return {
    input: detailed.input,
    output: detailed.output,
    cachedInput: detailed.cachedInput,
    missInput: detailed.missInput,
    cacheWrite: detailed.cacheWrite,
    ...(detailed.incomplete ? { incomplete: true } : {}),
  };
}

/** 把详细 usage 转成 LLMChunk.usage 负载。 */
export function usageChunkFields(detailed: NormalizedUsageDetailed): {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  cacheFeedback: 'reported' | 'absent';
  incomplete?: boolean;
} {
  return {
    input: detailed.input,
    output: detailed.output,
    cachedInput: detailed.cachedInput,
    missInput: detailed.missInput,
    cacheWrite: detailed.cacheWrite,
    ...(detailed.cacheWriteByTtl ? { cacheWriteByTtl: detailed.cacheWriteByTtl } : {}),
    cacheFeedback: detailed.cacheFeedback,
    ...(detailed.incomplete ? { incomplete: true } : {}),
  };
}

export { sumWriteByTtl } from './usage-vendors';
