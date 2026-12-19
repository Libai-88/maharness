import type { CacheCapabilityOverrideInfo } from '../../types';

export const CACHE_TTLS = ['5m', '30m', '1h', '12h'] as const;
export type CacheTtl = (typeof CACHE_TTLS)[number];
export const CACHE_HINT_OPTIONS = [
  { key: 'promptCacheKey', label: 'prompt_cache_key' },
  { key: 'retention', label: 'retention' },
  { key: 'gpt56Options', label: 'gpt56 options' },
  { key: 'gpt56Explicit', label: 'gpt56 explicit' },
  { key: 'anthropicTopLevel', label: 'anthropic 顶层' },
  { key: 'anthropicExplicit', label: 'anthropic 显式' },
  { key: 'explicitResource', label: '显式资源' },
] as const;

export interface CacheProfileDraft {
  mechanism: string;
  minPrefixTokens: string;
  readMultiplier: string;
  defaultTtl: string;
  dialect: string;
  writes: Record<CacheTtl, string>;
  usagePaths: string;
  hintsDisabled: string[];
}

const EMPTY_DRAFT: CacheProfileDraft = {
  mechanism: '',
  minPrefixTokens: '',
  readMultiplier: '',
  defaultTtl: '',
  dialect: '',
  writes: { '5m': '', '30m': '', '1h': '', '12h': '' },
  usagePaths: '',
  hintsDisabled: [],
};

function optionalNumberText(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

export function draftFromProfile(profile: CacheCapabilityOverrideInfo | null | undefined): CacheProfileDraft {
  if (!profile) return { ...EMPTY_DRAFT, writes: { ...EMPTY_DRAFT.writes }, hintsDisabled: [] };
  return {
    mechanism: profile.cacheMechanism ?? '',
    minPrefixTokens: optionalNumberText(profile.cacheMinPrefixTokens),
    readMultiplier: optionalNumberText(profile.cacheReadMultiplier),
    defaultTtl: profile.cacheDefaultTtl ?? '',
    dialect: profile.cacheUsageDialect ?? '',
    writes: {
      '5m': optionalNumberText(profile.cacheWriteMultipliers?.['5m']),
      '30m': optionalNumberText(profile.cacheWriteMultipliers?.['30m']),
      '1h': optionalNumberText(profile.cacheWriteMultipliers?.['1h']),
      '12h': optionalNumberText(profile.cacheWriteMultipliers?.['12h']),
    },
    usagePaths: (profile.cacheUsagePaths ?? []).join('\n'),
    hintsDisabled: [...(profile.cacheHintsDisabled ?? [])],
  };
}

function parseOptionalNumber(text: string, label: string, min: number, max: number, integer = false) {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
    throw new Error(`${label}须为 ${min}–${max}${integer ? ' 的整数' : ''}`);
  }
  return value;
}

export function draftToProfile(
  draft: CacheProfileDraft,
): { ok: true; value: CacheCapabilityOverrideInfo | null } | { ok: false; error: string } {
  try {
    const out: CacheCapabilityOverrideInfo = {};
    if (draft.mechanism) out.cacheMechanism = draft.mechanism as CacheCapabilityOverrideInfo['cacheMechanism'];
    const minPrefix = parseOptionalNumber(draft.minPrefixTokens, '最小前缀 token', 0, 2_000_000, true);
    if (minPrefix !== undefined) out.cacheMinPrefixTokens = minPrefix;
    const readMultiplier = parseOptionalNumber(draft.readMultiplier, '读取倍率', 0, 10);
    if (readMultiplier !== undefined) out.cacheReadMultiplier = readMultiplier;
    const writes: NonNullable<CacheCapabilityOverrideInfo['cacheWriteMultipliers']> = {};
    for (const ttl of CACHE_TTLS) {
      const value = parseOptionalNumber(draft.writes[ttl], `${ttl} 写入倍率`, 0, 20);
      if (value !== undefined) writes[ttl] = value;
    }
    if (Object.keys(writes).length) out.cacheWriteMultipliers = writes;
    if (draft.defaultTtl) out.cacheDefaultTtl = draft.defaultTtl as CacheCapabilityOverrideInfo['cacheDefaultTtl'];
    if (draft.dialect.trim()) out.cacheUsageDialect = draft.dialect.trim();
    const paths = draft.usagePaths
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (paths.length) out.cacheUsagePaths = [...new Set(paths)];
    if (draft.hintsDisabled.length) out.cacheHintsDisabled = [...new Set(draft.hintsDisabled)];
    return { ok: true, value: Object.keys(out).length ? out : null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
