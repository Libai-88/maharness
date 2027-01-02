/**
 * core/chat/cache/usage-vendors.ts —— 全供应商 usage 方言归一化的内置适配器实现（由 usage.ts 统一入口调度）。
 */
import type { CacheTtl, CacheWriteByTtl } from '../../../kernel/plugin-api';
import type { NormalizedUsageDetailed } from './types';

type Raw = Record<string, unknown>;

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : undefined;
  }
  return undefined;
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

export function sumWriteByTtl(byTtl: CacheWriteByTtl | undefined): number {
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
  const read = num(raw.cachedContentTokenCount) ?? num(raw.cached_content_token_count) ?? 0;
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

function hasAnthropicMixed(raw: Raw, promptTokens: number | undefined): boolean {
  if (promptTokens === undefined) return false;
  return num(raw.cache_read_input_tokens) !== undefined || num(raw.cache_creation_input_tokens) !== undefined;
}

/** OpenAI 兼容中转同时透传 Anthropic 缓存字段：按 OpenAI 的 prompt_tokens=总输入口径拆分并保持账本不变量。 */
function normalizeAnthropicMixed(raw: Raw, baseInput: number, output: number, incomplete: boolean): NormalizedUsageDetailed {
  const readField = num(raw.cache_read_input_tokens);
  const creation = parseAnthropicCreation(raw, num(raw.cache_creation_input_tokens));
  const read = readField ?? 0;
  const total = Math.max(baseInput, read + creation.total);
  const uncached = Math.max(0, total - read - creation.total);
  return {
    input: total,
    output,
    cachedInput: readField,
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

function firstNumber(raw: Raw, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = num(raw[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

export function readUsageBase(rawInput: Raw): UsageBase {
  const raw = record(rawInput.usage) ?? record(rawInput.usageMetadata) ?? record(rawInput.usage_metadata) ?? rawInput;
  const promptTokens = firstNumber(raw, ['prompt_tokens', 'promptTokens']);
  const baseInputRaw = promptTokens ?? firstNumber(raw, ['input_tokens', 'inputTokens', 'promptTokenCount', 'prompt_token_count']);
  const outputRaw = firstNumber(raw, [
    'completion_tokens',
    'completionTokens',
    'output_tokens',
    'outputTokens',
    'candidatesTokenCount',
    'candidates_token_count',
  ]);
  const incomplete = baseInputRaw === undefined || outputRaw === undefined;
  return { raw, promptTokens, baseInput: baseInputRaw ?? 0, output: outputRaw ?? 0, incomplete };
}

/** 按显式映射/供应商方言顺序调度归一化，返回完整账本或 absent 标记。 */
export function normalizeVendorUsage(
  raw: Raw,
  promptTokens: number | undefined,
  baseInput: number,
  output: number,
  incomplete: boolean,
  customPaths?: string[],
  explicitDialect?: string,
): NormalizedUsageDetailed {
  const custom = customPaths?.length ? normalizeCustom(raw, customPaths, baseInput, output, incomplete, explicitDialect) : null;
  if (custom) return custom;
  if (num(raw.prompt_cache_hit_tokens) !== undefined) return normalizeDeepSeek(raw, output, baseInput, incomplete);
  if (hasAnthropicUsage(raw, promptTokens)) return normalizeAnthropic(raw, output, baseInput, incomplete);
  const openAiDetails = openAiCacheDetails(raw);
  if (openAiDetails) return normalizeOpenAI(raw, openAiDetails, baseInput, output, incomplete);
  if (hasAnthropicMixed(raw, promptTokens)) return normalizeAnthropicMixed(raw, baseInput, output, incomplete);
  const topLevel = normalizeTopLevel(raw, baseInput, output, incomplete);
  if (topLevel) return topLevel;
  if (isGeminiUsage(raw)) return normalizeGemini(raw, baseInput, output, incomplete);
  if (isBedrockUsage(raw)) return normalizeBedrock(raw, baseInput, output, incomplete);
  return normalizeAbsent(baseInput, output, incomplete, explicitDialect);
}

function hasAnthropicUsage(raw: Raw, promptTokens: number | undefined): boolean {
  if (promptTokens !== undefined) return false;
  return num(raw.cache_read_input_tokens) !== undefined || num(raw.cache_creation_input_tokens) !== undefined;
}

function openAiCacheDetails(raw: Raw): Raw | undefined {
  const hasField = (details: Raw): boolean => num(details.cached_tokens) !== undefined || num(details.cache_write_tokens) !== undefined;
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
  return (
    num(raw.cachedContentTokenCount) !== undefined ||
    num(raw.cached_content_token_count) !== undefined ||
    num(raw.promptTokenCount) !== undefined ||
    num(raw.prompt_token_count) !== undefined
  );
}

function isBedrockUsage(raw: Raw): boolean {
  return num(raw.cacheReadInputTokens) !== undefined || num(raw.cacheWriteInputTokens) !== undefined;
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
