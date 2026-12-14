import type { ModelCallRecord } from '../kernel/model-call';
import type { Store } from './db';

export interface PricedModel {
  providerId: string;
  model: string;
  priceIn: number;
  priceOut: number;
  priceSource: 'configured' | 'catalog';
}

export interface ModelUsageProfile {
  samples: number;
  callsPerRun: number;
  inputTokens: number;
  outputTokens: number;
}

/** `Number.isFinite` 不做类型收窄，价格字段一律从这里过一遍：非有限或负数视为未配置 */
function nonNegative(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 两个价格必须同时有效才算可计价，避免半个价格算出错误成本 */
function pricePair(source: { priceIn?: number | null; priceOut?: number | null }): [number, number] | undefined {
  const priceIn = nonNegative(source.priceIn);
  const priceOut = nonNegative(source.priceOut);
  return priceIn === null || priceOut === null ? undefined : [priceIn, priceOut];
}

function priced(
  provider: { id: string; model: string },
  model: string,
  [priceIn, priceOut]: [number, number],
  priceSource: PricedModel['priceSource'],
): PricedModel {
  return { providerId: provider.id, model, priceIn, priceOut, priceSource };
}

export function resolvePricedModel(store: Store, providerId: string, model: string): PricedModel | undefined {
  const provider = store.listProviders().find((item) => item.enabled && item.id === providerId);
  if (!provider) return undefined;
  const capability = store.listModels(provider.id).find((item) => item.enabled && item.modelId === model);
  const catalogPrices = capability && capability.source !== 'inferred' ? pricePair(capability) : undefined;
  if (capability && catalogPrices) return priced(provider, model, catalogPrices, capability.source === 'manual' ? 'configured' : 'catalog');
  const providerPrices = model === provider.model ? pricePair(provider) : undefined;
  return providerPrices ? priced(provider, model, providerPrices, 'configured') : undefined;
}

export function firstPricedModel(store: Store): PricedModel | undefined {
  const provider = store.listProviders().find((item) => item.enabled);
  return provider ? resolvePricedModel(store, provider.id, provider.model) : undefined;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return 0;
  if (sorted.length % 2) return upper;
  return ((sorted[middle - 1] ?? upper) + upper) / 2;
}

/** 只有 input/output 都是有限数才算一次可用于估算的调用 */
function hasUsage(call: ModelCallRecord): call is ModelCallRecord & { input: number; output: number } {
  return typeof call.input === 'number' && Number.isFinite(call.input) && typeof call.output === 'number' && Number.isFinite(call.output);
}

export function modelUsageProfile(store: Store, tenantId: string, providerId: string, model: string): ModelUsageProfile | undefined {
  const calls = store.runs.reportedModelUsage(tenantId, providerId, model, 200).filter(hasUsage);
  if (!calls.length) return undefined;
  const byRun = new Map<string, ModelCallRecord[]>();
  for (const call of calls) {
    const runId = call.runId ?? '';
    byRun.set(runId, [...(byRun.get(runId) ?? []), call]);
  }
  return {
    samples: calls.length,
    callsPerRun: Math.max(1, Math.ceil(median([...byRun.values()].map((items) => items.length)))),
    inputTokens: Math.max(1, Math.ceil(median(calls.map((call) => call.input)))),
    outputTokens: Math.max(1, Math.ceil(median(calls.map((call) => call.output)))),
  };
}

export function estimateModelWorkloadCost(
  store: Store,
  input: {
    tenantId: string;
    pricedModel: PricedModel;
    promptTokens: number;
    outputTokens: number;
    fallbackCalls: number;
  },
): {
  costUsd: number;
  tokens: number;
  calls: number;
  source: 'configured' | 'historical';
  historySamples: number;
} {
  const history = modelUsageProfile(store, input.tenantId, input.pricedModel.providerId, input.pricedModel.model);
  const calls = history?.callsPerRun ?? Math.max(1, input.fallbackCalls);
  const promptTokens = Math.max(Math.max(1, Math.ceil(input.promptTokens)), history?.inputTokens ?? 0);
  const outputTokens = Math.max(Math.max(1, Math.ceil(input.outputTokens)), history?.outputTokens ?? 0);
  const tokens = calls * (promptTokens + outputTokens);
  const costUsd = (calls * (promptTokens * input.pricedModel.priceIn + outputTokens * input.pricedModel.priceOut)) / 1_000_000;
  return {
    costUsd: Math.round(costUsd * 1_000_000) / 1_000_000,
    tokens,
    calls,
    source: history ? 'historical' : 'configured',
    historySamples: history?.samples ?? 0,
  };
}
