/**
 * agent-model-attempt.ts —— 单条 provider 线路的一次模型尝试（含失败结算与重试判定）。
 * 从 AgentRunner.callModelTurn 抽出；控制流、事件文案与计费顺序保持不变。
 */
import type {
  AgentEvent,
  CacheUsageInput,
  ChatCachePlan,
  ChatOptions,
  KernelLike,
  LLMMessage,
  ProviderDef,
  RunOptions,
  StepHandle,
  ToolDef,
  TraceStepInit,
} from '../../kernel/plugin-api';
import {
  ContextCapacityError,
  callModel,
  classifyError,
  countMessageTokens,
  describeModelInput,
  estimateTokens,
  isContextOverflowError,
  modelOutputBudget,
  shouldRetry,
} from './agent-runtime';
import { estimateCost, pricesFor } from './provider';
import { abortableDelay } from './tool-executor';
import { isAbortError, TaskStoppedError } from './provider-health';
import type { RunMeter, RunStats } from './agent-support';
import type { ModelStream } from './agent-model-stream';
import { CacheEpochTracker, computePrefixFingerprint, estimateRequestTokens, historicalAnchor } from './cache/prefix';
import { predictReuseFromHistory } from './cache/autotune';
import { buildCachePlan, readCachePolicyConfig } from './cache/policy';
import { disabledHintsFor } from './cache/request-hints';
import { accountModelCache, previewCacheSettlement } from './cache/settle-accounting';

const cacheEpochTracker = new CacheEpochTracker();

export interface ModelChainState {
  sendHistory: LLMMessage[];
  activeProvider: ProviderDef;
  activeModel: string;
  lastErr: unknown;
  overflowCompacted: boolean;
  /** 前缀为什么变的显式提示（如 compaction），由下一次 attempt 消费 */
  cacheChangeHint?: string;
}

export interface AttemptContext {
  opts: RunOptions;
  kernel: KernelLike;
  traceId: string;
  turn: number;
  llmCtx: { history: LLMMessage[] };
  runStats: RunStats;
  meter: RunMeter;
  progress: { lastHistory: { role?: string; content?: string | null }[] | null };
  trace: { startStep: (init: TraceStepInit) => Pick<StepHandle, 'finish'> };
  sync: { count: number };
  reportUsageStatus: (status: 'reported' | 'estimated' | 'unknown') => void;
  costBudget?: number;
  stream: ModelStream;
  contextWindow: () => number;
  buildSendHistory: () => LLMMessage[];
  /** 最后一轮：支持 tool_choice 的适配器保留工具目录、用 tool_choice:'none' 禁用调用 */
  finalTurn: boolean;
  /** 最近一次 attempt 实际使用的缓存计划，供结算写入 Trace */
  cachePlanRef: { current?: ChatCachePlan };
}

export interface AttemptInput {
  ctx: AttemptContext;
  state: ModelChainState;
  chainModel: string;
  attempts: number;
  toolsForCall: ToolDef[];
  schemasForCall: { name: string; description: string; parameters: ToolDef['parameters'] }[];
}

/** 为本次尝试构造缓存计划：统一指纹、路由 key、TTL 门控与网关降级记忆。 */
function cachePlanForAttempt(
  ctx: AttemptContext,
  state: ModelChainState,
  chainModel: string,
  tools: AttemptInput['schemasForCall'],
): ChatCachePlan {
  const provider = state.activeProvider;
  const policy = readCachePolicyConfig((key, fallback) => ctx.kernel.config?.get(key, fallback));
  const cap = provider.models?.find((m) => m.modelId === chainModel);
  const system = state.sendHistory
    .filter((m) => m.role === 'system')
    .map((m) => m.content ?? '')
    .join('\n\n');
  const anchor = historicalAnchor(state.sendHistory, system);
  const fingerprint = computePrefixFingerprint({
    providerId: provider.id,
    protocol: provider.protocol,
    model: chainModel,
    system,
    tools,
    anchor,
  });
  const sessionKey = ctx.opts.sessionId ?? ctx.traceId;
  const routeKey = `${provider.id}|${chainModel}`;
  const observation = cacheEpochTracker.observe({
    sessionKey,
    routeKey,
    fingerprint,
    hintReason: state.cacheChangeHint,
  });
  if (state.cacheChangeHint) state.cacheChangeHint = undefined;
  const estimated = estimateRequestTokens(state.sendHistory, tools, provider.tokenizer);
  const disabled = [...(cap?.cacheHintsDisabled ?? []), ...disabledHintsFor(provider.id, chainModel)];
  const historyRow = ctx.kernel.cache?.stats?.().byProvider?.find((row) => row.providerId === provider.id && row.modelId === chainModel);
  const prediction = predictReuseFromHistory(historyRow);
  const { plan } = buildCachePlan({
    providerId: provider.id,
    protocol: provider.protocol,
    model: chainModel,
    cap,
    sessionKey,
    fingerprint,
    estimatedRequestTokens: estimated,
    ...(prediction ? { expectedReuse: prediction.expectedReuse, expectedIdleMs: prediction.expectedIdleMs } : {}),
    inputPricePerMillion: pricesFor(provider, chainModel).in,
    policy,
    disabledHints: disabled,
  });
  plan.epoch = observation.epoch;
  if (observation.changeReason) plan.changeReason = observation.changeReason;
  return plan;
}

/** 构造本次请求的用量结算钩子：callModel 落 ModelCallRecord 前按真实缓存价算成本与节省。 */
function usageSettlerFor(provider: ProviderDef, model: string, cachePlan: ChatCachePlan): NonNullable<ChatOptions['settleUsage']> {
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

/** 一次尝试：拿执行位 → 调模型 → 流式下发；失败交给 settleAttemptError 判定下一步。 */
export async function* runModelAttempt(input: AttemptInput): AsyncGenerator<AgentEvent, 'ok' | 'retry' | 'fail'> {
  const { ctx, state, chainModel, toolsForCall, schemasForCall } = input;
  const { opts, stream } = ctx;
  try {
    const release = opts.modelCallsManaged ? undefined : await opts.acquireExecution?.(opts.signal);
    try {
      const window = ctx.contextWindow();
      const outputBudget = modelOutputBudget(state.activeProvider, chainModel, window);
      const supportsToolChoice = state.activeProvider.toolChoiceNone === true;
      const keepTools = !ctx.finalTurn || supportsToolChoice;
      const effectiveTools = keepTools ? toolsForCall : [];
      const effectiveSchemas = keepTools ? schemasForCall : [];
      const cachePlan = cachePlanForAttempt(ctx, state, chainModel, effectiveSchemas);
      ctx.cachePlanRef.current = cachePlan;
      opts.onModelInput?.({
        diagnostics: {
          ...describeModelInput(state.sendHistory, effectiveSchemas, state.activeProvider.tokenizer),
          capabilityRevision: opts.capabilityRevision?.(),
        },
        usage: {
          inputTokens:
            countMessageTokens(state.sendHistory, state.activeProvider.tokenizer) + estimateTokens(JSON.stringify(effectiveSchemas)),
          window,
          outputReserve: outputBudget.limit,
          outputLimitSource: outputBudget.source,
        },
        turn: (opts.turnOffset ?? 0) + ctx.turn,
        providerId: state.activeProvider.id,
        model: chainModel,
        messages: state.sendHistory,
        tools: effectiveSchemas,
      });
      for await (const chunk of callModel(state.activeProvider, state.sendHistory, {
        model: chainModel,
        tools: effectiveTools,
        signal: opts.signal,
        responseFormat: opts.responseFormat,
        maxTokens: outputBudget.limit,
        ...(opts.reasoningEffort && !disabledHintsFor(state.activeProvider.id, chainModel).includes('reasoningEffort')
          ? { reasoningEffort: opts.reasoningEffort }
          : {}),
        ...(ctx.finalTurn && supportsToolChoice && effectiveTools.length > 0 ? { toolChoice: 'none' as const } : {}),
        cachePlan,
        settleUsage: usageSettlerFor(state.activeProvider, chainModel, cachePlan),
      })) {
        for (const ev of stream.push(chunk)) yield ev;
      }
    } finally {
      release?.();
    }
    for (const ev of stream.flush()) yield ev;
    return 'ok';
  } catch (err) {
    return yield* settleAttemptError({ ...input, err });
  }
}

/** 失败流的用量状态：有完整 usage 才算 reported/estimated，否则 unknown。 */
function usageStatusOf(stream: ModelStream): 'reported' | 'estimated' | 'unknown' {
  if (!stream.usage || stream.usage.incomplete) return 'unknown';
  return stream.usage.estimated ? 'estimated' : 'reported';
}

/** 重试判定：策略允许、预算未耗尽、外部额度未归零。 */
function retryAllowed(input: AttemptInput & { err: unknown }): boolean {
  const { ctx, attempts, err } = input;
  const { opts, meter } = ctx;
  return shouldRetry(err, attempts) && !(ctx.costBudget !== undefined && meter.cost >= ctx.costBudget) && opts.availableBudget?.() !== 0;
}

/** 失败结算：已发生的 usage 先入账；中止立即上抛；溢出压缩一次；其余按重试策略判定。 */
async function* settleAttemptError(input: AttemptInput & { err: unknown }): AsyncGenerator<AgentEvent, 'retry' | 'fail'> {
  const { ctx, state, err, attempts } = input;
  const { opts, stream, meter, trace, traceId, turn } = ctx;
  ctx.reportUsageStatus(usageStatusOf(stream));
  // A failed stream can still be billed. Settle before resetting its response.
  if (stream.usage) {
    const billed = stream.usage;
    meter.input += billed.input;
    meter.output += billed.output;
    const cacheMeta = accountModelCache({
      kernel: ctx.kernel,
      activeProvider: state.activeProvider,
      activeModel: state.activeModel,
      tIn: billed.input,
      tOut: billed.output,
      usage: billed,
      ...(ctx.cachePlanRef.current ? { cachePlan: ctx.cachePlanRef.current } : {}),
    });
    const cost =
      cacheMeta?.feedback === 'reported'
        ? cacheMeta.actualCost
        : estimateCost(state.activeProvider, billed.input, billed.output, state.activeModel);
    meter.cost += cost;
    opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
    stream.usage = undefined;
  }
  state.lastErr = err;
  if (opts.signal?.aborted || isAbortError(err)) throw err instanceof TaskStoppedError ? err : new TaskStoppedError('已停止');
  if (!state.overflowCompacted && isContextOverflowError(err) && opts.compactFn) {
    state.overflowCompacted = true;
    yield* compactOnOverflow(input);
    return 'retry';
  }
  const classified = classifyError(err);
  const retry = retryAllowed(input);
  trace.startStep({ traceId, turn, attempt: attempts + 1, parentId: opts.parentStepId, type: 'system', name: 'retry-policy' }).finish({
    outputSummary: `${classified.code}: ${retry ? 'retry' : 'stop'}${retry ? ` after ${classified.retryDelayMs}ms` : ''}`,
    errorCategory: classified.category,
    errorCode: classified.code,
    retryable: retry,
    retryDelayMs: classified.retryDelayMs,
  });
  if (retry) await abortableDelay(classified.retryDelayMs, opts.signal);
  return retry ? 'retry' : 'fail';
}

/** provider 报上下文溢出：只做一次 last-resort 摘要，压缩后重试同一线路。 */
export async function* compactOnOverflow(input: AttemptInput & { err: unknown }): AsyncGenerator<AgentEvent, boolean> {
  const { ctx, state } = input;
  const { opts, stream, meter, trace, traceId, turn } = ctx;
  try {
    const window = ctx.contextWindow();
    const compacted = await opts.compactFn?.(ctx.llmCtx.history, window, opts.signal, (billed) => {
      meter.input += billed.input;
      meter.output += billed.output;
      meter.cost += billed.cost;
      opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
    });
    if (!compacted?.length) throw new Error('压缩结果为空');
    ctx.llmCtx.history.splice(0, ctx.llmCtx.history.length, ...compacted);
    ctx.sync.count = ctx.llmCtx.history.length;
    state.sendHistory = ctx.buildSendHistory();
    state.cacheChangeHint = 'compaction';
    ctx.progress.lastHistory = state.sendHistory.map((message) => ({ role: message.role, content: message.content }));
    stream.resetAll();
    trace
      .startStep({ traceId, turn, parentId: opts.parentStepId, type: 'system', name: 'context-fallback' })
      .finish({ outputSummary: `provider overflow；压缩后重试（${ctx.llmCtx.history.length} 条）` });
    yield { type: 'retry', reason: 'attempt', detail: '上下文已满，压缩后重试' };
    return true;
  } catch (compactError) {
    if (opts.signal?.aborted || isAbortError(compactError)) throw new TaskStoppedError('已停止');
    const capacity = new ContextCapacityError(countMessageTokens(ctx.llmCtx.history, state.activeProvider.tokenizer), ctx.contextWindow());
    (capacity as Error & { cause?: unknown }).cause = input.err;
    throw capacity;
  }
}
