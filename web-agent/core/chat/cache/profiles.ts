/**
 * core/chat/cache/profiles.ts —— 供应商/模型缓存能力目录。
 * 内置主流厂商默认值；模型画像可覆盖；未知供应商走安全的 generic（只吃自动缓存、不假装有折扣）。
 */
import type { CacheProfile, CacheProfileOverride } from './types';
import type { ModelCapability } from '../../../kernel/plugin-api';

export interface CacheProfileInput {
  providerId?: string;
  protocol?: string;
  model: string;
  cap?: ModelCapability;
  disabledHints?: string[];
}

function base(partial: Partial<CacheProfile> & Pick<CacheProfile, 'family' | 'mechanism' | 'usageDialect'>): CacheProfile {
  return {
    hints: {},
    minPrefixTokens: 1024,
    ttlOptions: ['5m'],
    defaultTtl: '5m',
    pricing: { readMultiplier: 1, writeMultipliers: {}, confidence: 'profile' },
    ...partial,
  };
}

const ANTHROPIC: CacheProfile = base({
  family: 'anthropic',
  mechanism: 'breakpoint',
  hints: { anthropicCacheControl: 'top-level' },
  minPrefixTokens: 1024,
  maxBreakpoints: 4,
  ttlOptions: ['5m', '1h'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.1, writeMultipliers: { '5m': 1.25, '1h': 2 }, confidence: 'profile' },
  usageDialect: 'anthropic',
});

const OPENAI_GPT56: CacheProfile = base({
  family: 'openai',
  mechanism: 'breakpoint',
  hints: { promptCacheKey: true, gpt56Options: true },
  minPrefixTokens: 1024,
  maxBreakpoints: 4,
  ttlOptions: ['30m', '12h'],
  defaultTtl: '30m',
  pricing: { readMultiplier: 0.1, writeMultipliers: { '30m': 1.25, '12h': 2.5 }, confidence: 'profile' },
  usageDialect: 'openai',
});

const OPENAI_AUTO: CacheProfile = base({
  family: 'openai',
  mechanism: 'automatic',
  hints: { promptCacheKey: true, retention: true },
  minPrefixTokens: 1024,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.5, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
});

const DEEPSEEK: CacheProfile = base({
  family: 'deepseek',
  mechanism: 'automatic',
  minPrefixTokens: 64,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.1, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'deepseek',
});

const GEMINI: CacheProfile = base({
  family: 'gemini',
  mechanism: 'automatic',
  minPrefixTokens: 1024,
  ttlOptions: ['5m', '1h'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.1, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'gemini',
  explicitResource: true,
});

const QWEN: CacheProfile = base({
  family: 'qwen',
  mechanism: 'automatic',
  minPrefixTokens: 1024,
  ttlOptions: ['5m', '1h'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.2, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
  explicitResource: true,
});

const KIMI: CacheProfile = base({
  family: 'kimi',
  mechanism: 'automatic',
  minPrefixTokens: 1024,
  ttlOptions: ['5m', '1h'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.25, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
  explicitResource: true,
});

const GLM: CacheProfile = base({
  family: 'glm',
  mechanism: 'automatic',
  minPrefixTokens: 512,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.2, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
});

const GROK: CacheProfile = base({
  family: 'xai',
  mechanism: 'automatic',
  hints: { promptCacheKey: true },
  minPrefixTokens: 512,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.25, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
});

const MISTRAL: CacheProfile = base({
  family: 'mistral',
  mechanism: 'automatic',
  hints: { promptCacheKey: true },
  minPrefixTokens: 1024,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0.1, writeMultipliers: {}, confidence: 'profile' },
  usageDialect: 'openai',
});

const LOCAL: CacheProfile = base({
  family: 'local',
  mechanism: 'automatic',
  minPrefixTokens: 16,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 0, writeMultipliers: {}, confidence: 'unknown' },
  usageDialect: 'generic',
});

const GENERIC: CacheProfile = base({
  family: 'generic',
  mechanism: 'automatic',
  minPrefixTokens: 1024,
  ttlOptions: ['5m'],
  defaultTtl: '5m',
  pricing: { readMultiplier: 1, writeMultipliers: {}, confidence: 'unknown' },
  usageDialect: 'generic',
});

function cloneProfile(profile: CacheProfile): CacheProfile {
  return {
    ...profile,
    hints: { ...profile.hints },
    pricing: { ...profile.pricing, writeMultipliers: { ...profile.pricing.writeMultipliers } },
  };
}

function plainProfile(profile: CacheProfile): CacheProfile {
  return { ...profile, hints: {} };
}

function claudeProfile(protocol: string): CacheProfile {
  if (protocol === 'anthropic') return cloneProfile(ANTHROPIC);
  // 通过 OpenAI 兼容中转访问 Claude：请求侧不发 Anthropic 字段，只吃上游自动缓存/网关透传，usage 自动探测。
  return { ...cloneProfile(ANTHROPIC), mechanism: 'automatic', hints: {} };
}

interface VendorMatcher {
  model: RegExp;
  provider?: RegExp;
  profile: CacheProfile;
  cloneHints?: boolean;
}

const VENDOR_MATCHERS: VendorMatcher[] = [
  { model: /deepseek/, provider: /deepseek|deepseek-ai/, profile: DEEPSEEK },
  { model: /gpt-5[.-](?:6|[7-9]|\d{2,})|gpt-[6-9]\b/, profile: OPENAI_GPT56, cloneHints: true },
  {
    model: /gpt-|chatgpt-|(?:^|[-_/])o[134](?:[-_.]|$)/,
    provider: /^(openai|azure|azure-openai)$/,
    profile: OPENAI_AUTO,
    cloneHints: true,
  },
  { model: /gemini|google/, provider: /gemini|google|vertex|google-vertex|google-ai-studio/, profile: GEMINI },
  { model: /qwen|qwq|dashscope/, provider: /qwen|dashscope|aliyun|alibaba|bailian/, profile: QWEN },
  { model: /kimi|moonshot/, provider: /kimi|moonshot|moonshotai/, profile: KIMI },
  { model: /glm|zhipu|chatglm/, provider: /zhipu|glm|bigmodel|z-ai|zai/, profile: GLM },
  { model: /grok/, provider: /xai|x-ai|grok/, profile: GROK, cloneHints: true },
  { model: /mistral|magistral|codestral|devstral/, provider: /mistral|mistralai/, profile: MISTRAL, cloneHints: true },
];

function matchVendorProfile(model: string, provider: string): CacheProfile | undefined {
  // 模型名（含 OpenRouter/聚合网关的 vendor/model 前缀）优先于 provider 别名；
  // provider 兜底只用于模型名为自定义别名、无法从名称判断厂商的情况。
  const matched =
    VENDOR_MATCHERS.find((entry) => entry.model.test(model)) ?? VENDOR_MATCHERS.find((entry) => Boolean(entry.provider?.test(provider)));
  if (!matched) return undefined;
  return matched.cloneHints ? cloneProfile(matched.profile) : plainProfile(matched.profile);
}

/** 由 provider/protocol/model 推断 profile（未含模型画像覆盖）。 */
export function builtinCacheProfile(input: Pick<CacheProfileInput, 'providerId' | 'protocol' | 'model'>): CacheProfile {
  const provider = (input.providerId ?? '').toLowerCase();
  const model = (input.model ?? '').toLowerCase();
  const protocol = (input.protocol ?? 'openai').toLowerCase();
  if (protocol === 'gemini') return plainProfile(GEMINI);
  if (protocol === 'anthropic') return /kimi|moonshot/.test(`${model} ${provider}`) ? plainProfile(KIMI) : claudeProfile(protocol);
  if (protocol === 'ollama' || /ollama|vllm|sglang|lmstudio|llamacpp|localhost/.test(provider)) return plainProfile(LOCAL);
  if (/claude|anthropic/.test(`${model} ${provider}`)) return claudeProfile(protocol);
  return matchVendorProfile(model, provider) ?? plainProfile(GENERIC);
}

/** 把 ModelCapability 上的缓存覆盖字段应用到 profile。 */
export function applyCacheOverride(
  profile: CacheProfile,
  override: CacheProfileOverride & { disabledHints?: string[] } = {},
): CacheProfile {
  const hints = { ...profile.hints };
  for (const key of override.disabledHints ?? []) {
    if (key in hints) delete (hints as Record<string, unknown>)[key];
  }
  const pricing = {
    ...profile.pricing,
    ...(override.readMultiplier !== undefined ? { readMultiplier: override.readMultiplier, confidence: 'model' as const } : {}),
    ...(override.writeMultipliers ? { writeMultipliers: { ...override.writeMultipliers } } : {}),
    ...(override.storagePerMTokHour !== undefined ? { storagePerMTokHour: override.storagePerMTokHour } : {}),
  };
  return {
    ...profile,
    ...(override.mechanism ? { mechanism: override.mechanism } : {}),
    ...(override.minPrefixTokens !== undefined ? { minPrefixTokens: override.minPrefixTokens } : {}),
    ...(override.maxBreakpoints !== undefined ? { maxBreakpoints: override.maxBreakpoints } : {}),
    ...(override.ttlOptions ? { ttlOptions: [...override.ttlOptions] } : {}),
    ...(override.defaultTtl ? { defaultTtl: override.defaultTtl } : {}),
    ...(override.usageDialect ? { usageDialect: override.usageDialect } : {}),
    ...(override.explicitResource !== undefined ? { explicitResource: override.explicitResource } : {}),
    hints: override.hints ? { ...hints, ...override.hints } : hints,
    pricing,
  };
}

/** 综合 provider/protocol/model 与模型画像覆盖，得到最终 profile。 */
export function resolveCacheProfile(input: CacheProfileInput): CacheProfile {
  const builtin = builtinCacheProfile(input);
  const cap = input.cap;
  const override: CacheProfileOverride & { disabledHints?: string[] } = {};
  if (cap?.cacheMechanism) override.mechanism = cap.cacheMechanism;
  if (cap?.cacheMinPrefixTokens !== undefined) override.minPrefixTokens = cap.cacheMinPrefixTokens;
  if (cap?.cacheReadMultiplier !== undefined) override.readMultiplier = cap.cacheReadMultiplier;
  if (cap?.cacheWriteMultipliers) override.writeMultipliers = cap.cacheWriteMultipliers;
  if (cap?.cacheDefaultTtl) override.defaultTtl = cap.cacheDefaultTtl;
  if (cap?.cacheUsageDialect) override.usageDialect = cap.cacheUsageDialect;
  if (cap?.cacheHintsDisabled?.length) override.disabledHints = cap.cacheHintsDisabled;
  if (input.disabledHints?.length) override.disabledHints = [...(override.disabledHints ?? []), ...input.disabledHints];
  return applyCacheOverride(builtin, override);
}
