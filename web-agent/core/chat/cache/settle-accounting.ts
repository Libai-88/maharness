/**
 * core/chat/cache/settle-accounting.ts —— 模型调用结束后的缓存入账（从 agent-model-settle 抽出）。
 * 统一处理 reported（含 0 命中）/ absent、真实缓存价核算与 trace 字段。
 */
import type { CacheFeedback, CacheWriteByTtl, ChatCachePlan, KernelLike, ProviderDef } from '../../../kernel/plugin-api';
import { calculateCacheCost } from './pricing';
import { resolveCacheProfile } from './profiles';
import type { ModelStream } from '../agent-model-stream';

export interface SettlementCacheMeta {
  feedback: CacheFeedback;
  read: number;
  write: number;
  uncached: number;
  grossSaved: number;
  netSaved: number;
  writePremium: number;
  actualCost: number;
  baselineCost: number;
}

interface AccountInput {
  kernel: KernelLike;
  activeProvider: ProviderDef;
  activeModel: string;
  tIn: number;
  tOut: number;
  usage: ModelStream['usage'];
  cachePlan?: ChatCachePlan;
}

/** 供应商未回报写入 TTL 明细时，用本次请求实际使用的 TTL 兜底，避免错按默认短 TTL 计价。 */
function writeByTtlFor(usage: ModelStream['usage'], plan: ChatCachePlan | undefined): CacheWriteByTtl | undefined {
  if (usage?.cacheWriteByTtl) return usage.cacheWriteByTtl;
  const write = usage?.cacheWrite ?? 0;
  return write > 0 && plan?.ttl ? { [plan.ttl]: write } : undefined;
}

const EMPTY_META: Omit<SettlementCacheMeta, 'feedback' | 'uncached' | 'actualCost'> = {
  read: 0,
  write: 0,
  grossSaved: 0,
  netSaved: 0,
  writePremium: 0,
  baselineCost: 0,
};

function accountReported(input: AccountInput, profile: ReturnType<typeof resolveCacheProfile>): SettlementCacheMeta {
  const { kernel, activeProvider, activeModel, tIn, tOut, usage } = input;
  const write = usage?.cacheWrite && usage.cacheWrite > 0 ? usage.cacheWrite : 0;
  const read = usage?.cachedInput && usage.cachedInput > 0 ? usage.cachedInput : 0;
  const uncached = Math.max(0, tIn - read - write);
  const miss = usage?.missInput ?? uncached + write;
  const cacheWriteByTtl = writeByTtlFor(usage, input.cachePlan);
  const breakdown = calculateCacheCost(
    activeProvider,
    activeModel,
    { input: tIn, output: tOut, cacheRead: read, uncachedInput: uncached, cacheWriteTotal: write, cacheWriteByTtl },
    profile,
  );
  kernel.cache.recordProviderCacheHit(read, miss, {
    providerId: activeProvider.id,
    modelId: activeModel,
    feedback: 'reported',
    inputTokens: tIn,
    uncachedInput: uncached,
    ...(write > 0 ? { cacheWrite: write } : {}),
    ...(cacheWriteByTtl ? { cacheWriteByTtl } : {}),
    savedCostUsd: breakdown.grossSaved,
    netSavedUsd: breakdown.netSaved,
    writePremiumUsd: breakdown.writePremium,
    actualCostUsd: breakdown.actualCost,
    baselineCostUsd: breakdown.baselineCost,
    dialect: profile.usageDialect,
  });
  return {
    feedback: 'reported',
    read,
    write,
    uncached,
    grossSaved: breakdown.grossSaved,
    netSaved: breakdown.netSaved,
    writePremium: breakdown.writePremium,
    actualCost: breakdown.actualCost,
    baselineCost: breakdown.baselineCost,
  };
}

function accountAbsent(input: AccountInput): SettlementCacheMeta {
  const { kernel, activeProvider, activeModel, tIn } = input;
  kernel.cache.recordProviderCacheHit(0, 0, {
    providerId: activeProvider.id,
    modelId: activeModel,
    feedback: 'absent',
    inputTokens: tIn,
  });
  return { ...EMPTY_META, feedback: 'absent', uncached: tIn, actualCost: 0 };
}

/** 根据 usage 反馈状态入账：reported（含 0 命中）进入真实分母；absent 只记无反馈。 */
export function accountModelCache(input: AccountInput): SettlementCacheMeta | undefined {
  const usage = input.usage;
  if (!usage) return undefined;
  const feedback: CacheFeedback =
    usage.cacheFeedback ?? (usage.cachedInput !== undefined || usage.cacheWrite !== undefined ? 'reported' : 'absent');
  if (feedback === 'absent') return accountAbsent(input);
  const cap = input.activeProvider.models?.find((m) => m.modelId === input.activeModel);
  const profile = resolveCacheProfile({
    providerId: input.activeProvider.id,
    protocol: input.activeProvider.protocol,
    model: input.activeModel,
    cap,
  });
  return accountReported(input, profile);
}

/** trace 上的缓存诊断字段（保持旧字段完全不变，只追加新键）。 */
export function cacheTraceFields(meta: SettlementCacheMeta | undefined, cachePlan: ChatCachePlan | undefined): Record<string, unknown> {
  return {
    ...(meta
      ? {
          cacheFeedback: meta.feedback,
          ...(meta.write > 0 ? { cacheWrite: meta.write } : {}),
          cacheNetSaved: meta.netSaved,
          cacheActualCost: meta.actualCost,
        }
      : {}),
    ...(cachePlan
      ? {
          ...(cachePlan.prefixFingerprint ? { cachePrefixFingerprint: cachePlan.prefixFingerprint } : {}),
          ...(cachePlan.epoch ? { cacheEpoch: cachePlan.epoch } : {}),
          ...(cachePlan.changeReason ? { cacheChangeReason: cachePlan.changeReason } : {}),
          ...(cachePlan.routingKey ? { cacheRoutingKey: cachePlan.routingKey } : {}),
        }
      : {}),
  };
}
