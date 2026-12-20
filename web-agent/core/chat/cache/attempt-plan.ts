/**
 * core/chat/cache/attempt-plan.ts —— 模型尝试的缓存计划构造与真实用量结算。
 * 主请求与压缩请求共用同一份构造逻辑；压缩以 observe:false 调用，不推进会话 epoch。
 */
import type { CacheUsageInput, ChatCachePlan, ChatOptions, KernelLike, LLMMessage, ProviderDef, ToolDef } from '../../../kernel/plugin-api';
import { CacheEpochTracker, computePrefixComponents, computePrefixFingerprint, estimateRequestTokens, historicalAnchor } from './prefix';
import { predictReuseFromHistory } from './autotune';
import { buildCachePlan, readCachePolicyConfig } from './policy';
import { disabledHintsFor } from './request-hints';
import { previewCacheSettlement } from './settle-accounting';
import { estimateCost, pricesFor } from '../provider';

const cacheEpochTracker = new CacheEpochTracker();

export type CachePlanTool = Pick<ToolDef, 'name' | 'description' | 'parameters'>;

export interface BuildAttemptCachePlanInput {
  kernel?: KernelLike;
  provider: ProviderDef;
  model: string;
  lineage: string;
  sessionKey: string;
  messages: LLMMessage[];
  tools: readonly CachePlanTool[];
  /** 缺省 true；压缩等旁路请求传 false，不写 CacheEpochTracker。 */
  observe?: boolean;
  changeHint?: string;
}

export function buildAttemptCachePlan(input: BuildAttemptCachePlanInput): ChatCachePlan {
  const { kernel, provider, model, lineage, sessionKey, messages, tools } = input;
  const policy = readCachePolicyConfig((key, fallback) => (kernel ? kernel.config.get(key, fallback) : fallback));
  const cap = provider.models?.find((item) => item.modelId === model);
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content ?? '')
    .join('\n\n');
  const anchor = historicalAnchor(messages, system);
  const fingerprint = computePrefixFingerprint({
    providerId: provider.id,
    protocol: provider.protocol,
    model,
    system,
    tools: [...tools],
    anchor,
  });
  const routeKey = `${provider.id}|${model}`;
  const components = input.observe === false ? undefined : computePrefixComponents({ system, tools: [...tools], messages, anchor });
  const observation =
    input.observe === false
      ? undefined
      : cacheEpochTracker.observe({
          lineage,
          sessionKey,
          routeKey,
          fingerprint,
          hintReason: input.changeHint,
          ...(components ? { components } : {}),
        });
  const estimated = estimateRequestTokens(messages, [...tools], provider.tokenizer);
  const disabled = [...(cap?.cacheHintsDisabled ?? []), ...disabledHintsFor(provider.id, model)];
  const historyRow = kernel?.cache?.stats?.().byProvider?.find((row) => row.providerId === provider.id && row.modelId === model);
  const prediction = predictReuseFromHistory(historyRow);
  const { plan } = buildCachePlan({
    providerId: provider.id,
    protocol: provider.protocol,
    model,
    cap,
    sessionKey,
    lineage,
    fingerprint,
    estimatedRequestTokens: estimated,
    ...(prediction ? { expectedReuse: prediction.expectedReuse, expectedIdleMs: prediction.expectedIdleMs } : {}),
    inputPricePerMillion: pricesFor(provider, model).in,
    policy,
    disabledHints: disabled,
  });
  if (observation) {
    plan.epoch = observation.epoch;
    if (observation.changeReason) plan.changeReason = observation.changeReason;
  }
  return plan;
}

/** 构造本次请求的用量结算钩子：callModel 落 ModelCallRecord 前按真实缓存价算成本与节省。 */
export function usageSettlerFor(provider: ProviderDef, model: string, cachePlan: ChatCachePlan): NonNullable<ChatOptions['settleUsage']> {
  return (usage: CacheUsageInput) => {
    if (
      usage.incomplete ||
      !Number.isSafeInteger(usage.input) ||
      usage.input < 0 ||
      !Number.isSafeInteger(usage.output) ||
      usage.output < 0
    ) {
      return undefined;
    }
    if (provider.priceSource === 'unknown') return undefined;
    const prices = pricesFor(provider, model);
    if (!Number.isFinite(prices.in) || !Number.isFinite(prices.out)) return undefined;
    const meta = previewCacheSettlement({
      activeProvider: provider,
      activeModel: model,
      tIn: usage.input,
      tOut: usage.output,
      usage,
      cachePlan,
    });
    if (meta?.feedback === 'reported') {
      return {
        cost: meta.actualCost,
        feedback: 'reported',
        grossSaved: meta.grossSaved,
        netSaved: meta.netSaved,
        writePremium: meta.writePremium,
        baselineCost: meta.baselineCost,
      };
    }
    return { cost: estimateCost(provider, usage.input, usage.output, model), feedback: 'absent' };
  };
}
