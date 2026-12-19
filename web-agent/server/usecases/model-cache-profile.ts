/**
 * server/usecases/model-cache-profile.ts —— 模型级缓存覆盖字段的校验与归一化。
 * 输入来自 PATCH /api/providers/:id/models 的 cacheProfile；null 表示清空覆盖。
 */
import type { CacheCapabilityOverride, CacheMechanism, CacheTtl, CacheWriteByTtl } from '../../kernel/plugin-api';

const MECHANISMS: readonly CacheMechanism[] = ['automatic', 'breakpoint', 'explicit-resource', 'none'];
const TTLS: readonly CacheTtl[] = ['5m', '30m', '1h', '12h'];
const HINT_KEYS = new Set([
  'promptCacheKey',
  'retention',
  'gpt56Options',
  'gpt56Explicit',
  'anthropicTopLevel',
  'anthropicExplicit',
  'explicitResource',
]);
const ALLOWED_KEYS = new Set([
  'cacheMechanism',
  'cacheMinPrefixTokens',
  'cacheReadMultiplier',
  'cacheWriteMultipliers',
  'cacheDefaultTtl',
  'cacheUsageDialect',
  'cacheUsagePaths',
  'cacheHintsDisabled',
]);
const DIALECT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const DOT_PATH_RE = /^(?:[A-Za-z0-9_$-]+\.)*[A-Za-z0-9_$-]+$/;
const POINTER_PATH_RE = /^(?:\/[A-Za-z0-9_~.$-]+)+$/;
const BLOCKED_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

export type CacheProfileValidation = { ok: true; value: CacheCapabilityOverride | null } | { ok: false; error: string };

export function isValidUsagePath(value: string): boolean {
  if (value.length < 2 || value.length > 128) return false;
  const isPointer = value.startsWith('/');
  if (!(isPointer ? POINTER_PATH_RE : DOT_PATH_RE).test(value)) return false;
  if (isPointer && /~(?![01])/.test(value)) return false;
  const parts = value.split(isPointer ? '/' : '.').filter(Boolean);
  if (parts[0] === 'usage') parts.shift();
  return parts.length > 0 && !parts.some((part) => BLOCKED_SEGMENTS.has(part));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function numberIn(value: unknown, label: string, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}必须是数字`);
  if (integer && !Number.isInteger(value)) throw new Error(`${label}必须是整数`);
  if (value < min || value > max) throw new Error(`${label}必须在 ${min}–${max} 之间`);
  return value;
}

function parseMechanism(value: unknown): CacheMechanism | undefined {
  if (!hasValue(value)) return undefined;
  if (!MECHANISMS.includes(value as CacheMechanism)) throw new Error('cacheMechanism 非法');
  return value as CacheMechanism;
}

function parseMinPrefix(value: unknown): number | undefined {
  return hasValue(value) ? numberIn(value, 'cacheMinPrefixTokens', 0, 2_000_000, true) : undefined;
}

function parseReadMultiplier(value: unknown): number | undefined {
  return hasValue(value) ? numberIn(value, 'cacheReadMultiplier', 0, 10) : undefined;
}

function parseTtl(value: unknown): CacheTtl | undefined {
  if (!hasValue(value)) return undefined;
  if (!TTLS.includes(value as CacheTtl)) throw new Error('cacheDefaultTtl 非法');
  return value as CacheTtl;
}

function parseDialect(value: unknown): string | undefined {
  if (!hasValue(value)) return undefined;
  if (typeof value !== 'string' || !DIALECT_RE.test(value.trim())) {
    throw new Error('cacheUsageDialect 须为 1–32 位字母/数字/下划线/短横');
  }
  return value.trim().toLowerCase();
}

function parseWriteMultipliers(value: unknown): CacheWriteByTtl | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('cacheWriteMultipliers 必须是按 TTL 分组的对象');
  const out: CacheWriteByTtl = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!TTLS.includes(key as CacheTtl)) throw new Error(`cacheWriteMultipliers 含未知 TTL: ${key}`);
    if (raw === null || raw === undefined) continue;
    out[key as CacheTtl] = numberIn(raw, `cacheWriteMultipliers.${key}`, 0, 20);
  }
  return Object.keys(out).length ? out : undefined;
}

function parseUsagePaths(value: unknown): string[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('cacheUsagePaths 必须是字符串数组');
  if (value.length > 16) throw new Error('cacheUsagePaths 最多 16 条');
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error('cacheUsagePaths 每项必须是字符串');
    const path = raw.trim();
    if (!isValidUsagePath(path)) {
      throw new Error(`cacheUsagePaths 路径非法: ${raw}（支持点路径或 /usage/... 形式的 JSON Pointer）`);
    }
    if (!out.includes(path)) out.push(path);
  }
  return out.length ? out : undefined;
}

function parseHintsDisabled(value: unknown): string[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('cacheHintsDisabled 必须是字符串数组');
  if (value.length > 16) throw new Error('cacheHintsDisabled 最多 16 项');
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error('cacheHintsDisabled 每项必须是字符串');
    const hint = raw.trim();
    if (!HINT_KEYS.has(hint)) throw new Error(`cacheHintsDisabled 含未知提示: ${raw}`);
    if (!out.includes(hint)) out.push(hint);
  }
  return out.length ? out : undefined;
}

function assign<K extends keyof CacheCapabilityOverride>(
  out: CacheCapabilityOverride,
  key: K,
  value: CacheCapabilityOverride[K] | undefined,
): void {
  if (value !== undefined) out[key] = value;
}

function buildOverride(input: Record<string, unknown>): CacheCapabilityOverride {
  const out: CacheCapabilityOverride = {};
  assign(out, 'cacheMechanism', parseMechanism(input.cacheMechanism));
  assign(out, 'cacheMinPrefixTokens', parseMinPrefix(input.cacheMinPrefixTokens));
  assign(out, 'cacheReadMultiplier', parseReadMultiplier(input.cacheReadMultiplier));
  assign(out, 'cacheWriteMultipliers', parseWriteMultipliers(input.cacheWriteMultipliers));
  assign(out, 'cacheDefaultTtl', parseTtl(input.cacheDefaultTtl));
  assign(out, 'cacheUsageDialect', parseDialect(input.cacheUsageDialect));
  assign(out, 'cacheUsagePaths', parseUsagePaths(input.cacheUsagePaths));
  assign(out, 'cacheHintsDisabled', parseHintsDisabled(input.cacheHintsDisabled));
  return out;
}

export function validateCacheProfile(input: unknown): CacheProfileValidation {
  if (input === null) return { ok: true, value: null };
  if (!isRecord(input)) return { ok: false, error: 'cacheProfile 必须是对象或 null' };
  try {
    const unknownKey = Object.keys(input).find((key) => !ALLOWED_KEYS.has(key));
    if (unknownKey) throw new Error(`未知缓存画像字段: ${unknownKey}`);
    const out = buildOverride(input);
    return { ok: true, value: Object.keys(out).length ? out : null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
