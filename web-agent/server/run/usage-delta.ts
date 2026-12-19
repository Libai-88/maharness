import type { ModelCallRecord } from '../../kernel/model-call';
import type { RunRecord } from '../../kernel/run';

export interface RunUsageDelta {
  cost: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached?: number;
  tokensCacheMiss?: number;
  cacheWriteTokens?: number;
  cacheFeedback?: { reported: number; absent: number };
  cacheGrossSaved?: number;
  cacheNetSaved?: number;
  cacheWritePremium?: number;
}

/** 把一次模型调用的可加字段整理成运行账本增量（缓存字段缺省不落空值）。 */
export function usageDeltaOf(call: ModelCallRecord): RunUsageDelta {
  const cacheFeedback = call.cacheFeedback
    ? { reported: call.cacheFeedback === 'reported' ? 1 : 0, absent: call.cacheFeedback === 'absent' ? 1 : 0 }
    : undefined;
  return {
    cost: call.cost ?? 0,
    tokensIn: call.input ?? 0,
    tokensOut: call.output ?? 0,
    ...(call.cachedInput !== undefined ? { tokensCached: call.cachedInput } : {}),
    ...(call.missInput !== undefined ? { tokensCacheMiss: call.missInput } : {}),
    ...(call.cacheWriteTokens !== undefined ? { cacheWriteTokens: call.cacheWriteTokens } : {}),
    ...(cacheFeedback ? { cacheFeedback } : {}),
    ...(call.cacheGrossSaved !== undefined ? { cacheGrossSaved: call.cacheGrossSaved } : {}),
    ...(call.cacheNetSaved !== undefined ? { cacheNetSaved: call.cacheNetSaved } : {}),
    ...(call.cacheWritePremium !== undefined ? { cacheWritePremium: call.cacheWritePremium } : {}),
  };
}

function addOptional(current: number | undefined, delta: number | undefined): number | undefined {
  if (delta === undefined) return current;
  return (current ?? 0) + delta;
}

function mergeFeedback(current: RunRecord['cacheFeedback'], delta: RunRecord['cacheFeedback']): RunRecord['cacheFeedback'] {
  if (!current && !delta) return undefined;
  return { reported: (current?.reported ?? 0) + (delta?.reported ?? 0), absent: (current?.absent ?? 0) + (delta?.absent ?? 0) };
}

/** 把增量累加到运行记录上（当前记录与父记录共用），返回可直接交给 repo.update 的补丁。 */
export function applyUsageDelta(current: RunRecord, delta: RunUsageDelta): Partial<RunRecord> {
  const tokensCached = addOptional(current.tokensCached, delta.tokensCached);
  const tokensCacheMiss = addOptional(current.tokensCacheMiss, delta.tokensCacheMiss);
  const cacheWriteTokens = addOptional(current.cacheWriteTokens, delta.cacheWriteTokens);
  const cacheFeedback = mergeFeedback(current.cacheFeedback, delta.cacheFeedback);
  const cacheGrossSaved = addOptional(current.cacheGrossSaved, delta.cacheGrossSaved);
  const cacheNetSaved = addOptional(current.cacheNetSaved, delta.cacheNetSaved);
  const cacheWritePremium = addOptional(current.cacheWritePremium, delta.cacheWritePremium);
  return {
    cost: current.cost + delta.cost,
    tokensIn: current.tokensIn + delta.tokensIn,
    tokensOut: current.tokensOut + delta.tokensOut,
    ...(tokensCached !== undefined ? { tokensCached } : {}),
    ...(tokensCacheMiss !== undefined ? { tokensCacheMiss } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(cacheFeedback !== undefined ? { cacheFeedback } : {}),
    ...(cacheGrossSaved !== undefined ? { cacheGrossSaved } : {}),
    ...(cacheNetSaved !== undefined ? { cacheNetSaved } : {}),
    ...(cacheWritePremium !== undefined ? { cacheWritePremium } : {}),
  };
}
