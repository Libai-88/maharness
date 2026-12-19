/**
 * core/chat/cache/usage.ts —— 全供应商 usage 方言归一化。
 *
 * 核心不变量（reported 时）：
 *   uncachedInput + cacheRead + cacheWriteTotal === input（总输入）
 *   missInput = uncachedInput + cacheWriteTotal（保持旧口径：cacheRead + missInput === input）
 *
 * 与旧 normalizeUsage 的区别：
 *  - 区分「供应商无缓存字段（absent）」与「真实 0 命中（reported, read=0）」；
 *  - 支持 OpenAI 新旧字段、DeepSeek、Anthropic（含 5m/1h 明细）、Kimi、Gemini、Bedrock、自定义路径；
 *  - 旧 normalizeUsage 继续返回旧形状，避免破坏既有契约与测试。
 */
import type { CacheTtl, CacheWriteByTtl } from '../../../kernel/plugin-api';
import type { NormalizedUsageDetailed, UsageNormalizeOptions } from './types';

type Raw = Record<string, unknown>;

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

function record(value: unknown): Raw | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined;
}

const BLOCKED_PATH_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** 支持点路径（usage.a.b）与 RFC 6901 JSON Pointer（/usage/a/b，含 ~0/~1 转义）。 */
function pathParts(path: string): string[] {
  const trimmed = path.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('/')) {
    const parts = trimmed
      .slice(1)
      .split('/')
      .filter((part) => part.length > 0)
      .map(decodePointerToken);
    return parts[0] === 'usage' ? parts.slice(1) : parts;
  }
  const parts = trimmed.split('.').filter(Boolean);
  return parts[0] === 'usage' ? parts.slice(1) : parts;
}

function pathGet(raw: Raw, path: string): unknown {
  let cur: unknown = raw;
  for (const key of pathParts(path)) {
    if (BLOCKED_PATH_KEYS.has(key)) return undefined;
    const obj = record(cur);
    if (!obj) return undefined;
    cur = obj[key];
  }
  return cur;
}

function ttlNumber(details: Raw | undefined, keys: string[]): number | undefined {
  if (!details) return undefined;
  for (const key of keys) {
    const value = num(details[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** 解析 OpenAI 风格 cache_write_tokens_details（兼容 ttl_30m / ttl_30m_tokens 命名）。 */
export function parseWriteTtlDetails(details: unknown): CacheWriteByTtl | undefined {
  const obj = record(details);
  if (!obj) return undefined;
  const ttl30 = ttlNumber(obj, ['ttl_30m', 'ttl_30m_tokens']);
  const ttl12 = ttlNumber(obj, ['ttl_12h', 'ttl_12h_tokens']);
  const out: CacheWriteByTtl = {};
  if (ttl30 !== undefined) out['30m'] = ttl30;
  if (ttl12 !== undefined) out['12h'] = ttl12;
  return Object.keys(out).length ? out : undefined;
}

function parseAnthropicCreation(raw: Raw, creationInput: number | undefined): { total: number; byTtl?: CacheWriteByTtl } {
  const nested = record(raw.cache_creation);
  const five = ttlNumber(nested, ['ephemeral_5m_input_tokens']);
  const oneHour = ttlNumber(nested, ['ephemeral_1h_input_tokens']);
  const detailSum = (five ?? 0) + (oneHour ?? 0);
  const total = creationInput ?? (detailSum > 0 ? detailSum : undefined);
  if (total === undefined) return { total: 0 };
  const byTtl: CacheWriteByTtl = {};
  if (five !== undefined) byTtl['5m'] = five;
  if (oneHour !== undefined) byTtl['1h'] = oneHour;
  const remainder = total - detailSum;
  if (remainder > 0) byTtl['5m'] = (byTtl['5m'] ?? 0) + remainder;
  return { total, ...(Object.keys(byTtl).length ? { byTtl } : {}) };
}

function sumWriteByTtl(byTtl: CacheWriteByTtl | undefined): number {
  if (!byTtl) return 0;
  return (Object.keys(byTtl) as CacheTtl[]).reduce((sum, key) => sum + (byTtl[key] ?? 0), 0);
}

function normalizeDeepSeek(raw: Raw, output: number, baseInput: number, incomplete: boolean): NormalizedUsageDetailed {
  const hit = num(raw.prompt_cache_hit_tokens) ?? 0;
  const missRaw = num(raw.prompt_cache_miss_tokens);
  const uncached = missRaw ?? Math.max(0, baseInput - hit);
  const input = hit + uncached;
  return {
    input,
    output,
    cachedInput: hit,
    missInput: uncached,
    cacheRead: hit,
    uncachedInput: uncached,
    cacheWriteTotal: 0,
    cacheFeedback: 'reported',
    cacheDialect: 'deepseek',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function normalizeAnthropic(raw: Raw, output: number, baseInput: number, incomplete: boolean): NormalizedUsageDetailed {
  const readField = num(raw.cache_read_input_tokens);
  const creation = parseAnthropicCreation(raw, num(raw.cache_creation_input_tokens));
  const read = readField ?? 0;
  const input = baseInput + read + creation.total;
  const uncached = baseInput;
  return {
    input,
    output,
    cachedInput: readField, // 保留旧契约：只有 read 字段出现时才有值（0 合法）
    missInput: uncached + creation.total,
    cacheRead: read,
    uncachedInput: uncached,
    cacheWriteTotal: creation.total,
    ...(creation.byTtl ? { cacheWriteByTtl: creation.byTtl } : {}),
    ...(creation.total > 0 ? { cacheWrite: creation.total } : {}),
    cacheFeedback: 'reported',
    cacheDialect: 'anthropic',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function normalizeOpenAI(raw: Raw, details: Raw, input: number, output: number, incomplete: boolean): NormalizedUsageDetailed {
  const read = num(details.cached_tokens) ?? 0;
  const write = num(details.cache_write_tokens) ?? num(raw.cache_write_tokens) ?? 0;
  const byTtl = parseWriteTtlDetails(details.cache_write_tokens_details ?? raw.cache_write_tokens_details);
  const total = Math.max(input, read + write);
  const uncached = Math.max(0, total - read - write);
  return {
    input: total,
    output,
    cachedInput: read,
    missInput: uncached + write,
    cacheRead: read,
    uncachedInput: uncached,
    cacheWriteTotal: write,
    ...(byTtl ? { cacheWriteByTtl: byTtl } : {}),
    ...(write > 0 ? { cacheWrite: write } : {}),
    cacheFeedback: 'reported',
    cacheDialect: 'openai',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function normalizeGemini(raw: Raw, input: number, output: number, incomplete: boolean): NormalizedUsageDetailed {
  const read = num(raw.cachedContentTokenCount) ?? 0;
  const uncached = Math.max(0, input - read);
  return {
    input: Math.max(input, read),
    output,
    cachedInput: read,
    missInput: uncached,
    cacheRead: read,
    uncachedInput: uncached,
    cacheWriteTotal: 0,
    cacheFeedback: 'reported',
    cacheDialect: 'gemini',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function normalizeBedrock(raw: Raw, baseInput: number, output: number, incomplete: boolean): NormalizedUsageDetailed {
  const read = num(raw.cacheReadInputTokens) ?? 0;
  const write = num(raw.cacheWriteInputTokens) ?? 0;
  // Bedrock Converse 的 inputTokens 视为未缓存基数；缓存读写单列。
  const uncached = baseInput;
  const input = uncached + read + write;
  return {
    input,
    output,
    cachedInput: read,
    missInput: uncached + write,
    cacheRead: read,
    uncachedInput: uncached,
    cacheWriteTotal: write,
    ...(write > 0 ? { cacheWrite: write } : {}),
    cacheFeedback: 'reported',
    cacheDialect: 'bedrock',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function normalizeCustom(
  raw: Raw,
  paths: string[],
  input: number,
  output: number,
  incomplete: boolean,
  dialect?: string,
): NormalizedUsageDetailed | null {
  let read: number | undefined;
  let write = 0;
  for (const path of paths) {
    const value = num(pathGet(raw, path));
    if (value === undefined) continue;
    if (/write|creation/i.test(path)) write = Math.max(write, value);
    else read = Math.max(read ?? 0, value);
  }
  if (read === undefined && write === 0) return null;
  const cached = read ?? 0;
  const total = Math.max(input, cached + write);
  const uncached = Math.max(0, total - cached - write);
  return {
    input: total,
    output,
    cachedInput: cached,
    missInput: uncached + write,
    cacheRead: cached,
    uncachedInput: uncached,
    cacheWriteTotal: write,
    ...(write > 0 ? { cacheWrite: write } : {}),
    cacheFeedback: 'reported',
    cacheDialect: dialect ?? 'custom',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

interface UsageBase {
  raw: Raw;
  promptTokens: number | undefined;
  baseInput: number;
  output: number;
  incomplete: boolean;
}

function readUsageBase(rawInput: Raw): UsageBase {
  const raw = record(rawInput.usageMetadata) ?? rawInput;
  const promptTokens = num(raw.prompt_tokens);
  const baseInputRaw = promptTokens ?? num(raw.input_tokens) ?? num(raw.promptTokenCount) ?? num(raw.inputTokens);
  const outputRaw = num(raw.completion_tokens) ?? num(raw.output_tokens) ?? num(raw.candidatesTokenCount);
  const incomplete = baseInputRaw === undefined || outputRaw === undefined;
  return { raw, promptTokens, baseInput: baseInputRaw ?? 0, output: outputRaw ?? 0, incomplete };
}

function hasAnthropicUsage(raw: Raw, promptTokens: number | undefined): boolean {
  if (promptTokens !== undefined) return false;
  return typeof raw.cache_read_input_tokens === 'number' || typeof raw.cache_creation_input_tokens === 'number';
}

function openAiCacheDetails(raw: Raw): Raw | undefined {
  const hasField = (details: Raw): boolean => typeof details.cached_tokens === 'number' || typeof details.cache_write_tokens === 'number';
  const candidates = [raw.prompt_tokens_details, raw.input_tokens_details, raw.prompt_cache_details];
  for (const candidate of candidates) {
    const details = record(candidate);
    if (details && hasField(details)) return details;
  }
  return undefined;
}

function normalizeTopLevel(raw: Raw, baseInput: number, output: number, incomplete: boolean): NormalizedUsageDetailed | null {
  const cached = num(raw.cached_tokens);
  const topWrite = num(raw.cache_write_tokens);
  if (cached === undefined && topWrite === undefined) return null;
  const read = cached ?? 0;
  const write = topWrite ?? 0;
  const total = Math.max(baseInput, read + write);
  const uncached = Math.max(0, total - read - write);
  return {
    input: total,
    output,
    cachedInput: read,
    missInput: uncached + write,
    cacheRead: read,
    uncachedInput: uncached,
    cacheWriteTotal: write,
    ...(write > 0 ? { cacheWrite: write } : {}),
    cacheFeedback: 'reported',
    cacheDialect: 'openai-top-level',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

function isGeminiUsage(raw: Raw): boolean {
  return typeof raw.cachedContentTokenCount === 'number' || num(raw.promptTokenCount) !== undefined;
}

function isBedrockUsage(raw: Raw): boolean {
  return typeof raw.cacheReadInputTokens === 'number' || typeof raw.cacheWriteInputTokens === 'number';
}

function normalizeAbsent(baseInput: number, output: number, incomplete: boolean, dialect: string | undefined): NormalizedUsageDetailed {
  return {
    input: baseInput,
    output,
    cacheRead: 0,
    uncachedInput: baseInput,
    cacheWriteTotal: 0,
    cacheFeedback: 'absent',
    cacheDialect: dialect ?? 'none',
    ...(incomplete ? { incomplete: true } : {}),
  };
}

/**
 * 详细归一化：返回账本所需的完整拆分。
 * 未识别任何缓存字段时 feedback='absent'，绝不当成 0 命中。
 */
export function normalizeUsageDetailed(rawInput: Raw, options: UsageNormalizeOptions = {}): NormalizedUsageDetailed {
  const { raw, promptTokens, baseInput, output, incomplete } = readUsageBase(rawInput);
  const explicitDialect = options.dialect?.toLowerCase();
  // 用户显式配置的映射优先于内置启发式，便于纠正长尾网关的非标准字段语义。
  const custom = options.customPaths?.length
    ? normalizeCustom(raw, options.customPaths, baseInput, output, incomplete, explicitDialect)
    : null;
  if (custom) return custom;
  if (typeof raw.prompt_cache_hit_tokens === 'number') return normalizeDeepSeek(raw, output, baseInput, incomplete);
  if (hasAnthropicUsage(raw, promptTokens)) return normalizeAnthropic(raw, output, baseInput, incomplete);
  const openAiDetails = openAiCacheDetails(raw);
  if (openAiDetails) return normalizeOpenAI(raw, openAiDetails, baseInput, output, incomplete);
  const topLevel = normalizeTopLevel(raw, baseInput, output, incomplete);
  if (topLevel) return topLevel;
  if (isGeminiUsage(raw)) return normalizeGemini(raw, baseInput, output, incomplete);
  if (isBedrockUsage(raw)) return normalizeBedrock(raw, baseInput, output, incomplete);
  return normalizeAbsent(baseInput, output, incomplete, explicitDialect);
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

export { sumWriteByTtl };
