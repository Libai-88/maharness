/**
 * core/chat/cache/policy.ts —— 缓存 ROI 策略：最小前缀门控、TTL 选择、路由 key 与提示开关。
 * 纯函数为主，便于单测；不发送任何付费预热请求。
 */
import { createHash } from 'node:crypto';
import { resolveCacheProfile } from './profiles';
import { breakEvenReads, idleThresholdMs } from './pricing';
import type { CacheProfile, CacheRequestPlan, CacheTtl } from './types';
import type { ChatCachePlan, ModelCapability } from '../../../kernel/plugin-api';

export type CachePolicyMode = 'off' | 'economy' | 'auto' | 'aggressive';

export interface CachePolicyConfig {
  enabled?: boolean;
  policy?: CachePolicyMode;
  longTtl?: boolean;
  retention?: boolean;
  defaultTtl?: CacheTtl;
  /** 单次调用允许的最大写入溢价（USD）；undefined=不限（仍受 ROI 逻辑约束） */
  maxWritePremiumUsd?: number;
  /** GPT-5.6+ 显式模式开关：默认关闭，仅在真实网关验收后显式开启 */
  gpt56Explicit?: boolean;
  /** 显式缓存资源开关（Gemini cachedContents / Qwen / Kimi 内联）：默认关闭 */
  explicitResources?: boolean;
}

const POLICY_MODES = new Set(['off', 'economy', 'aggressive', 'auto']);
const TTL_OPTIONS = new Set(['5m', '30m', '1h', '12h']);

function readPolicyMode(raw: Record<string, unknown> | undefined): CachePolicyMode {
  const mode = String(raw?.policy ?? '');
  return (POLICY_MODES.has(mode) ? mode : 'auto') as CachePolicyMode;
}

function readDefaultTtl(raw: Record<string, unknown> | undefined): CacheTtl | undefined {
  const ttl = String(raw?.defaultTtl ?? '');
  return TTL_OPTIONS.has(ttl) ? (ttl as CacheTtl) : undefined;
}

function readMaxWritePremium(raw: Record<string, unknown> | undefined): number | undefined {
  const max = raw?.maxWritePremiumUsd;
  return typeof max === 'number' && Number.isFinite(max) && max >= 0 ? max : undefined;
}

export function readCachePolicyConfig(get: (key: string, fallback?: unknown) => unknown): CachePolicyConfig {
  const raw = get('cache.l3', {}) as Record<string, unknown> | undefined;
  const policy = readPolicyMode(raw);
  const defaultTtl = readDefaultTtl(raw);
  const maxWritePremiumUsd = readMaxWritePremium(raw);
  return {
    enabled: raw?.enabled !== false && policy !== 'off',
    policy,
    longTtl: raw?.longTtl === true,
    retention: raw?.retention === true,
    gpt56Explicit: raw?.gpt56Explicit === true,
    explicitResources: raw?.explicitResources === true,
    ...(defaultTtl ? { defaultTtl } : {}),
    ...(maxWritePremiumUsd !== undefined ? { maxWritePremiumUsd } : {}),
  };
}

export interface BuildCachePlanInput {
  providerId: string;
  protocol?: string;
  model: string;
  cap?: ModelCapability;
  sessionKey: string;
  /** Prompt 缓存谱系（默认 sessionKey）：路由亲和 key 只随谱系/模型/厂商变化，不随前缀指纹抖动。 */
  lineage?: string;
  fingerprint: string;
  estimatedRequestTokens: number;
  /** 预计未来 TTL 窗口内还会复用该前缀的次数（缺省按 1 次处理，仅用于长 TTL 门控） */
  expectedReuse?: number;
  /** 预计空闲/工具耗时（ms），仅用于判断是否值得升级长 TTL */
  expectedIdleMs?: number;
  /** 输入单价（USD/百万 token），用于按写入溢价上限做门控；缺省不做金额门控 */
  inputPricePerMillion?: number;
  policy?: CachePolicyConfig;
  disabledHints?: string[];
}

function shortHash(value: string, len = 32): string {
  return createHash('sha256').update(value).digest('hex').slice(0, len);
}

function lineageFor(input: { sessionKey?: string; lineage?: string }): string {
  return input.lineage ?? input.sessionKey ?? '';
}

/** 稳定路由亲和 key：只依赖 provider/model/lineage，前缀变化（压缩、工具面刷新）不能让会话换桶。 */
export function routingKeyFor(input: { providerId: string; model: string; lineage: string }): string {
  return `mh_${shortHash(`${input.providerId}|${input.model}|${input.lineage}`, 32)}`;
}

function longTtlWorthIt(profile: CacheProfile, input: BuildCachePlanInput, shortTtl: CacheTtl, longCandidate: CacheTtl): boolean {
  // 未提供会话复用预测时，aggressive + longTtl 视为用户显式授权（仍受写入溢价上限约束）；
  // 有预测（复用次数 / 空闲时长）时按其做 ROI 门控。
  if (input.expectedReuse === undefined && input.expectedIdleMs === undefined) return true;
  const reuse = input.expectedReuse ?? 1;
  const writeMult = profile.pricing.writeMultipliers[longCandidate] ?? 1;
  const needed = breakEvenReads(profile.pricing.readMultiplier, writeMult);
  const idle = input.expectedIdleMs ?? 0;
  const idleNeeded = idle >= idleThresholdMs(shortTtl);
  if (reuse < needed) return false;
  if (needed > 0) return idleNeeded;
  return idleNeeded || reuse > 1;
}

function pickTtl(profile: CacheProfile, config: CachePolicyConfig, input: BuildCachePlanInput): CacheTtl {
  const options = profile.ttlOptions.length ? profile.ttlOptions : ([profile.defaultTtl] as CacheTtl[]);
  if (config.policy === 'economy') return options[0] ?? '5m';
  const desired = config.defaultTtl && options.includes(config.defaultTtl) ? config.defaultTtl : profile.defaultTtl;
  const shortTtl = options[0] ?? desired;
  const longCandidate = options[options.length - 1] ?? desired;
  if (!config.longTtl) {
    // 未显式允许长 TTL：auto/economy 默认短 TTL，绝不擅自打开付费写入。
    return desired === longCandidate && longCandidate !== shortTtl ? shortTtl : desired;
  }
  if (config.policy === 'auto' && input.expectedReuse === undefined && input.expectedIdleMs === undefined) {
    // auto + 无 L3 历史预测时保持保守，不升级长 TTL。
    return shortTtl;
  }
  return longTtlWorthIt(profile, input, shortTtl, longCandidate) ? longCandidate : shortTtl;
}

interface WriteBudget {
  ttl: CacheTtl;
  allowed: boolean;
}

/** 写入溢价上限门控：超过上限先退到写入倍率最低的 TTL；仍超限则禁用会产生写入费用的显式提示。 */
function resolveWriteBudget(profile: CacheProfile, config: CachePolicyConfig, input: BuildCachePlanInput, ttl: CacheTtl): WriteBudget {
  const max = config.maxWritePremiumUsd;
  const price = input.inputPricePerMillion;
  const writeOptions = profile.ttlOptions.filter((option) => profile.pricing.writeMultipliers[option] !== undefined);
  if (max === undefined || !price || price <= 0 || !writeOptions.length) return { ttl, allowed: true };
  const premiumOf = (option: CacheTtl): number => {
    const mult = profile.pricing.writeMultipliers[option] ?? 1;
    return (input.estimatedRequestTokens / 1_000_000) * price * Math.max(0, mult - 1);
  };
  if (premiumOf(ttl) <= max) return { ttl, allowed: true };
  const cheapest =
    [...writeOptions].sort((a, b) => (profile.pricing.writeMultipliers[a] ?? 1) - (profile.pricing.writeMultipliers[b] ?? 1))[0] ?? ttl;
  return { ttl: cheapest, allowed: premiumOf(cheapest) <= max };
}

type AnthropicMode = 'none' | 'top-level' | 'explicit';

function anthropicModeFor(profile: CacheProfile, disabled: string[], belowMin: boolean, writeAllowed: boolean): AnthropicMode {
  const control = profile.hints.anthropicCacheControl;
  if (!control || disabled.includes('anthropicExplicit')) return 'none';
  if (belowMin || !writeAllowed) return 'none';
  if (disabled.includes('anthropicTopLevel')) return 'explicit';
  return control === 'both' ? 'top-level' : control;
}

function gpt56Allowed(profile: CacheProfile, config: CachePolicyConfig, belowMin: boolean, writeAllowed: boolean): boolean {
  if (!profile.hints.gpt56Options) return false;
  return !belowMin && writeAllowed && config.policy !== 'economy';
}

function retentionFor(profile: CacheProfile, config: CachePolicyConfig): '24h' | 'in_memory' | undefined {
  if (!profile.hints.retention) return undefined;
  return config.retention ? '24h' : 'in_memory';
}

function explicitModeFor(plan: CacheRequestPlan, config: CachePolicyConfig, disabledHints: string[]): boolean {
  return Boolean(plan.gpt56Options) && config.gpt56Explicit === true && !disabledHints.includes('gpt56Explicit');
}

function explicitFamilyFor(
  profile: CacheProfile,
  protocol: string | undefined,
  config: CachePolicyConfig,
  belowMin: boolean,
  writeAllowed: boolean,
  disabledHints: string[],
): 'gemini' | 'qwen' | 'kimi' | undefined {
  if (!config.explicitResources || !profile.explicitResource || belowMin || !writeAllowed) return undefined;
  if (disabledHints.includes('explicitResource')) return undefined;
  const wire = (protocol ?? 'openai').toLowerCase();
  if (profile.family === 'gemini') return wire === 'gemini' ? 'gemini' : undefined;
  if (profile.family === 'qwen') return wire === 'openai' ? 'qwen' : undefined;
  if (profile.family === 'kimi') return wire === 'openai' || wire === 'anthropic' ? 'kimi' : undefined;
  return undefined;
}

function applyExplicitResource(
  plan: CacheRequestPlan,
  profile: CacheProfile,
  input: BuildCachePlanInput,
  config: CachePolicyConfig,
  belowMin: boolean,
  writeAllowed: boolean,
  disabledHints: string[],
): void {
  const family = explicitFamilyFor(profile, input.protocol, config, belowMin, writeAllowed, disabledHints);
  plan.explicitResource = Boolean(family);
  if (!family) return;
  plan.explicitFamily = family;
  plan.explicitScopeKey = routingKeyFor({ providerId: input.providerId, model: input.model, lineage: lineageFor(input) });
}

/**
 * 生成请求缓存计划。核心门控：
 *  - 关闭/无机制 → 不发提示；
 *  - 前缀低于供应商最小可缓存长度 → 关闭显式断点/写入选项（自动缓存仍由 provider 自行决定）；
 *  - economy 模式只选最短 TTL，不主动发高写入溢价选项；
 *  - 未知/不支持的提示字段不进入 plan。
 */
export function buildCachePlan(input: BuildCachePlanInput): { profile: CacheProfile; plan: ChatCachePlan } {
  const profile = resolveCacheProfile({
    providerId: input.providerId,
    protocol: input.protocol,
    model: input.model,
    cap: input.cap,
    disabledHints: input.disabledHints,
  });
  const config = input.policy ?? {};
  const enabled = config.enabled !== false && (config.policy ?? 'auto') !== 'off' && profile.mechanism !== 'none';
  const plan: CacheRequestPlan = {
    prefixFingerprint: input.fingerprint,
    estimatedPrefixTokens: input.estimatedRequestTokens,
    lineage: lineageFor(input),
  };
  const disabledHints = [...(input.disabledHints ?? [])];
  if (!enabled) {
    plan.anthropicMode = 'none';
    plan.gpt56Options = false;
    plan.gpt56Explicit = false;
    plan.explicitResource = false;
    plan.disabledHints = ['all'];
    return { profile, plan: plan as ChatCachePlan };
  }
  if (disabledHints.length) plan.disabledHints = disabledHints;
  const belowMin = input.estimatedRequestTokens < profile.minPrefixTokens;
  const budget = resolveWriteBudget(profile, config, input, pickTtl(profile, config, input));
  plan.ttl = budget.ttl;
  plan.promptCacheKey = Boolean(profile.hints.promptCacheKey && !disabledHints.includes('promptCacheKey'));
  if (plan.promptCacheKey)
    plan.routingKey = routingKeyFor({ providerId: input.providerId, model: input.model, lineage: lineageFor(input) });
  plan.anthropicMode = anthropicModeFor(profile, disabledHints, belowMin, budget.allowed);
  if (plan.anthropicMode !== 'none') plan.breakpoints = profile.maxBreakpoints ?? 4;
  plan.gpt56Options = gpt56Allowed(profile, config, belowMin, budget.allowed);
  plan.gpt56Explicit = explicitModeFor(plan, config, disabledHints);
  applyExplicitResource(plan, profile, input, config, belowMin, budget.allowed, disabledHints);
  if (profile.hints.gpt56Options && !plan.gpt56Options) plan.anthropicMode = 'none';
  const retention = retentionFor(profile, config);
  if (retention) plan.retention = retention;
  return { profile, plan: plan as ChatCachePlan };
}
