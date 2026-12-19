/**
 * core/chat/cache/pricing.ts —— 按真实缓存价格计算单次模型调用成本与净节省。
 * 不 import provider.ts，避免循环依赖；直接从 ProviderDef 的 prices/models 读取输入输出价。
 */
import type { CacheProfile, CachePriceBreakdown, CacheTtl, NormalizedUsageDetailed } from './types';
import type { ModelCapability, ProviderDef } from '../../../kernel/plugin-api';

export interface ModelPricePair {
  in: number;
  out: number;
}

export function modelPricePair(provider: Pick<ProviderDef, 'prices' | 'models'>, model: string): ModelPricePair {
  const cap = provider.models?.find((item: ModelCapability) => item.modelId === model);
  if (cap) return { in: cap.priceIn ?? 0, out: cap.priceOut ?? 0 };
  return provider.prices ?? { in: 0, out: 0 };
}

function writeMultiplier(profile: CacheProfile, ttl: CacheTtl | undefined): number {
  const pricing = profile.pricing;
  if (ttl && pricing.writeMultipliers[ttl] !== undefined) return pricing.writeMultipliers[ttl] as number;
  if (pricing.writeMultipliers[profile.defaultTtl] !== undefined) return pricing.writeMultipliers[profile.defaultTtl] as number;
  const first = Object.values(pricing.writeMultipliers).find((v) => typeof v === 'number');
  return first ?? 1;
}

type CacheCostUsage = Pick<
  NormalizedUsageDetailed,
  'input' | 'output' | 'cacheRead' | 'uncachedInput' | 'cacheWriteTotal' | 'cacheWriteByTtl'
>;

function writeCostFor(usage: CacheCostUsage, profile: CacheProfile, inputPrice: number): { cost: number; premium: number } {
  const total = usage.cacheWriteTotal;
  if (total <= 0) return { cost: 0, premium: 0 };
  const basePrice = (total / 1_000_000) * inputPrice;
  const byTtl = usage.cacheWriteByTtl;
  let cost = 0;
  if (byTtl) {
    const entries = (Object.entries(byTtl) as [CacheTtl, number | undefined][]).filter(
      (entry): entry is [CacheTtl, number] => typeof entry[1] === 'number' && entry[1] > 0,
    );
    const sum = entries.reduce((acc, [, n]) => acc + n, 0);
    if (sum > 0) {
      let remaining = total;
      for (const [ttl, n] of entries) {
        const allocated = sum >= total ? (n / sum) * total : n;
        remaining -= allocated;
        cost += (allocated / 1_000_000) * inputPrice * writeMultiplier(profile, ttl);
      }
      if (remaining > 0) cost += (remaining / 1_000_000) * inputPrice * writeMultiplier(profile, profile.defaultTtl);
    }
  }
  if (cost === 0) cost = basePrice * writeMultiplier(profile, profile.defaultTtl);
  return { cost, premium: cost - basePrice };
}

/** 按 usage 明细和缓存 profile 计算真实成本、毛节省、写入溢价、净节省。 */
export function calculateCacheCost(
  provider: Pick<ProviderDef, 'prices' | 'models'>,
  model: string,
  usage: Pick<NormalizedUsageDetailed, 'input' | 'output' | 'cacheRead' | 'uncachedInput' | 'cacheWriteTotal' | 'cacheWriteByTtl'>,
  profile: CacheProfile,
  storageTokens = 0,
  storageHours = 0,
): CachePriceBreakdown {
  const price = modelPricePair(provider, model);
  const inputPrice = Number.isFinite(price.in) && price.in > 0 ? price.in : 0;
  const outputPrice = Number.isFinite(price.out) && price.out > 0 ? price.out : 0;
  const uncachedCost = (usage.uncachedInput / 1_000_000) * inputPrice;
  const readCost = (usage.cacheRead / 1_000_000) * inputPrice * profile.pricing.readMultiplier;
  const write = writeCostFor(usage, profile, inputPrice);
  const storageCost =
    storageTokens > 0 && storageHours > 0 && (profile.pricing.storagePerMTokHour ?? 0) > 0
      ? (storageTokens / 1_000_000) * (profile.pricing.storagePerMTokHour as number) * storageHours
      : 0;
  const outputCost = (usage.output / 1_000_000) * outputPrice;
  const actualCost = uncachedCost + readCost + write.cost + storageCost + outputCost;
  const baselineCost = (usage.input / 1_000_000) * inputPrice + outputCost;
  const baseWriteCost = (usage.cacheWriteTotal / 1_000_000) * inputPrice;
  const grossSaved = baselineCost - ((usage.uncachedInput / 1_000_000) * inputPrice + outputCost);
  const writePremium = Math.max(0, write.cost + storageCost - baseWriteCost);
  const netSaved = baselineCost - actualCost;
  return {
    inputPrice,
    outputPrice,
    uncachedCost,
    readCost,
    writeCost: write.cost,
    storageCost,
    outputCost,
    actualCost,
    baselineCost,
    grossSaved,
    writePremium,
    netSaved,
  };
}

/** 成本口径：simulate 实际成本；从未配置价格时返回 0（不编造）。 */
export function actualCallCost(
  provider: Pick<ProviderDef, 'prices' | 'models'>,
  model: string,
  usage: Pick<NormalizedUsageDetailed, 'input' | 'output' | 'cacheRead' | 'uncachedInput' | 'cacheWriteTotal' | 'cacheWriteByTtl'>,
  profile: CacheProfile,
): number {
  return calculateCacheCost(provider, model, usage, profile).actualCost;
}

/** 盈亏平衡所需未来缓存读取次数（写入溢价 / 每次读取节省）。 */
/** 长 TTL 决策使用的空闲时长门槛（需覆盖短 TTL 窗口才值得升级）。 */
export function idleThresholdMs(ttl: CacheTtl): number {
  const thresholds: Record<CacheTtl, number> = { '5m': 300_000, '30m': 1_800_000, '1h': 3_600_000, '12h': 43_200_000 };
  return thresholds[ttl];
}

export function breakEvenReads(readMultiplier: number, writeMultiplier: number): number {
  const savingPerRead = 1 - readMultiplier;
  if (savingPerRead <= 0) return Number.POSITIVE_INFINITY;
  const extra = writeMultiplier - 1;
  if (extra <= 0) return 0;
  return extra / savingPerRead;
}
