/**
 * core/chat/cache/autotune.ts —— 从 L3 历史命中账本估算前缀复用，给出保守 TTL 建议。
 * 原则：样本不足不猜测；auto 模式只给建议，不擅自打开付费长 TTL 写入（需用户显式 longTtl）。
 */
import { breakEvenReads, idleThresholdMs } from './pricing';
import type { CacheProfile, CacheTtl } from './types';
import type { CachePolicyConfig } from './policy';
import type { ProviderCacheStats } from '../../../kernel/plugin-api';

export const AUTOTUNE_MIN_SAMPLES = 5;

export interface CacheReusePrediction {
  expectedReuse: number;
  expectedIdleMs: number;
  confidence: 'low' | 'high';
  sampleRequests: number;
  reason: string;
}

export interface AutoTuneSuggestion extends CacheReusePrediction {
  shortTtl: CacheTtl;
  suggestedTtl: CacheTtl;
  /** 建议的长 TTL 是否会产生额外写入成本（需要用户显式 opt-in） */
  paidWrite: boolean;
  requiresOptIn: boolean;
  /** 当前配置下是否已被采纳（仅当用户打开 longTtl 且策略为 auto 时） */
  applied: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 由某条线路的 L3 真实反馈账本估算复用次数与空闲窗口；样本 < 5 时不出预测。 */
export function predictReuseFromHistory(history: ProviderCacheStats | undefined): CacheReusePrediction | undefined {
  if (!history || history.reportedRequests < AUTOTUNE_MIN_SAMPLES || history.inputTokens <= 0) return undefined;
  const denominator = Math.max(history.writeTokens + history.uncachedTokens, 1);
  const reuse = round2(clamp(1 + history.readTokens / denominator, 1, 4));
  const idleMs = reuse >= 3 ? 3_600_000 : reuse >= 2 ? 600_000 : 0;
  const hitShare = history.inputTokens > 0 ? Math.min(1, history.readTokens / history.inputTokens) : 0;
  const confidence: CacheReusePrediction['confidence'] =
    history.reportedRequests >= 20 && history.inputTokens >= 20_000 && history.readTokens > 0 ? 'high' : 'low';
  const reason =
    history.readTokens > 0
      ? `近 ${history.reportedRequests} 次反馈历史命中约 ${Math.round(hitShare * 100)}%，估算复用 ${reuse} 次`
      : `近 ${history.reportedRequests} 次反馈未观测到缓存读取，维持短 TTL`;
  return { expectedReuse: reuse, expectedIdleMs: idleMs, confidence, sampleRequests: history.reportedRequests, reason };
}

function longTtlCandidate(profile: CacheProfile): CacheTtl {
  const options = profile.ttlOptions.length ? profile.ttlOptions : ([profile.defaultTtl] as CacheTtl[]);
  return options[options.length - 1] ?? profile.defaultTtl;
}

function shortTtlCandidate(profile: CacheProfile): CacheTtl {
  const options = profile.ttlOptions.length ? profile.ttlOptions : ([profile.defaultTtl] as CacheTtl[]);
  return options[0] ?? profile.defaultTtl;
}

/** 只在 auto 模式给出保守建议：满足盈亏平衡 + 空闲门槛才建议长 TTL；不自动产生付费写入。 */
export function autoTuneSuggestion(
  history: ProviderCacheStats | undefined,
  profile: CacheProfile,
  config: CachePolicyConfig,
): AutoTuneSuggestion | undefined {
  if ((config.policy ?? 'auto') !== 'auto') return undefined;
  const prediction = predictReuseFromHistory(history);
  if (!prediction) return undefined;
  const shortTtl = shortTtlCandidate(profile);
  const longTtl = longTtlCandidate(profile);
  const writeMult = profile.pricing.writeMultipliers[longTtl] ?? 1;
  const needed = breakEvenReads(profile.pricing.readMultiplier, writeMult);
  const idleEnough = prediction.expectedIdleMs >= idleThresholdMs(shortTtl);
  const worthLong = longTtl !== shortTtl && prediction.expectedReuse >= needed && idleEnough;
  const suggestedTtl = worthLong ? longTtl : shortTtl;
  const applied = suggestedTtl === longTtl && config.longTtl === true;
  return {
    ...prediction,
    shortTtl,
    suggestedTtl,
    paidWrite: worthLong && writeMult > 1,
    requiresOptIn: suggestedTtl !== shortTtl,
    applied,
  };
}
