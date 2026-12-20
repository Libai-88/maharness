import { normalizeLegacyUsage } from './cache/usage';

/** 各厂商 usage 缓存字段归一化（OpenAI 兼容 + Anthropic 兼容双路）：
 *  - DeepSeek：prompt_cache_hit_tokens + prompt_cache_miss_tokens（和 = prompt_tokens）
 *  - OpenAI / 智谱：prompt_tokens_details.cached_tokens（命中）；miss = prompt - cached
 *  - Anthropic：input_tokens 不含缓存读写；cache_read + cache_creation 分别映射为命中与写入
 *  不识别任何字段（provider 不支持缓存）时返回 undefined，调用方按「无反馈」处理。 */
export function normalizeUsage(raw: Record<string, unknown>): {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  incomplete?: boolean;
} {
  return normalizeLegacyUsage(raw);
}
