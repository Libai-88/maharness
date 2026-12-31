/**
 * agent-model-attempt.ts —— 单条 provider 线路的一次模型尝试（含失败结算与重试判定）。
 * 从 AgentRunner.callModelTurn 抽出；控制流、事件文案与计费顺序保持不变。
 */
import type {
  AgentEvent,
  ChatCachePlan,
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
  isContextOverflowError,
  type modelOutputBudget,
  shouldRetry,
} from './agent-runtime';
import { estimateCost } from './provider';
import { abortableDelay } from './tool-executor';
import { isAbortError, LLMHttpError, TaskStoppedError } from './provider-health';
import { noteProviderRetry } from './provider-rate-limit';
import type { RunMeter, RunStats } from './agent-support';
import type { ModelStream } from './agent-model-stream';
import { buildAttemptCachePlan, usageSettlerFor } from './cache/attempt-plan';
import { disabledHintsFor } from './cache/request-hints';
import { accountModelCache } from './cache/settle-accounting';
import { compactRequestFor } from './agent-model-plan';
import { resolveTurnOutputBudget } from './output-budget';

/** 单条 provider 线路单轮最大尝试次数（首次 + 最多 2 次瞬态重试），由重试策略逐次把关。 */
export const PROVIDER_MAX_ATTEMPTS = 3;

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
  systemPrompt: string;
  runStats: RunStats;
  meter: RunMeter;
  progress: {
    lastHistory: { role?: string; content?: string | null; tool_calls?: LLMMessage['tool_calls']; tool_call_id?: string }[] | null;
    outputBudgetBoost?: number;
  };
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

interface AttemptRequest {
  window: number;
  outputBudget: ReturnType<typeof modelOutputBudget>;
  supportsToolChoice: boolean;
  effectiveTools: ToolDef[];
  effectiveSchemas: AttemptInput['schemasForCall'];
  cachePlan: ChatCachePlan;
}

/** 组装本次尝试的缓存计划并回报模型输入诊断；返回实际发送面。 */
function prepareAttemptRequest(
  ctx: AttemptContext,
  state: ModelChainState,
  chainModel: string,
  toolsForCall: ToolDef[],
  schemasForCall: AttemptInput['schemasForCall'],
): AttemptRequest {
  const { opts } = ctx;
  const window = ctx.contextWindow();
  const outputBudget = resolveTurnOutputBudget(state.activeProvider, chainModel, window, opts.maxTokens, ctx.progress.outputBudgetBoost);
  const supportsToolChoice = state.activeProvider.toolChoiceNone === true;
  const keepTools = !ctx.finalTurn || supportsToolChoice;
  const effectiveTools = keepTools ? toolsForCall : [];
  const effectiveSchemas = keepTools ? schemasForCall : [];
  const sessionKey = opts.sessionId ?? ctx.traceId;
  const lineage = opts.promptCacheLineage ?? sessionKey;
  const cachePlan = buildAttemptCachePlan({
    kernel: ctx.kernel,
    provider: state.activeProvider,
    model: chainModel,
    lineage,
    sessionKey,
    messages: state.sendHistory,
    tools: effectiveSchemas,
    changeHint: state.cacheChangeHint,
  });
  if (state.cacheChangeHint) state.cacheChangeHint = undefined;
  ctx.cachePlanRef.current = cachePlan;
  const turn = (opts.turnOffset ?? 0) + ctx.turn;
  if (opts.onModelInput) {
    const diagnostics = {
      ...describeModelInput(state.sendHistory, effectiveSchemas, state.activeProvider.tokenizer),
      capabilityRevision: opts.capabilityRevision?.(),
    };
    opts.onModelInput({
      diagnostics,
      usage: {
        inputTokens: diagnostics.messageTokens + diagnostics.toolTokens,
        window,
        outputReserve: outputBudget.limit,
        outputLimitSource: outputBudget.source,
      },
      turn,
      providerId: state.activeProvider.id,
      model: chainModel,
      messages: state.sendHistory,
      tools: effectiveSchemas,
    });
  }
  return { window, outputBudget, supportsToolChoice, effectiveTools, effectiveSchemas, cachePlan };
}

/** 一次尝试：拿执行位 → 调模型 → 流式下发；失败交给 settleAttemptError 判定下一步。 */
export async function* runModelAttempt(input: AttemptInput): AsyncGenerator<AgentEvent, 'ok' | 'retry' | 'fail'> {
  const { ctx, state, chainModel, toolsForCall, schemasForCall } = input;
  const { opts, stream } = ctx;
  try {
    const release = opts.modelCallsManaged ? undefined : await opts.acquireExecution?.(opts.signal);
    try {
      const { outputBudget, supportsToolChoice, effectiveTools, cachePlan } = prepareAttemptRequest(
        ctx,
        state,
        chainModel,
        toolsForCall,
        schemasForCall,
      );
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

/**
 * 重试判定：策略允许、预算未耗尽、外部额度未归零。
 * HTTP 5xx/429 保持每线最多 2 次尝试契约；仅 socket/传输层瞬态断连（fetch failed / NETWORK_TRANSIENT）放宽到最多 3 次。
 */
function isReconnectableDrop(err: unknown): boolean {
  if (classifyError(err).code !== 'NETWORK_TRANSIENT') return false;
  const e = err as { cause?: { code?: unknown }; code?: unknown } | null;
  return (e?.cause?.code ?? e?.code) !== 'ECONNREFUSED';
}

function retryAllowed(input: AttemptInput & { err: unknown }): boolean {
  const { ctx, attempts, err } = input;
  const { opts, meter } = ctx;
  const maxAttempts = isReconnectableDrop(err) ? PROVIDER_MAX_ATTEMPTS : 2;
  return (
    shouldRetry(err, attempts, maxAttempts) &&
    !(ctx.costBudget !== undefined && meter.cost >= ctx.costBudget) &&
    opts.availableBudget?.() !== 0
  );
}

/** 网络瞬态断连指数退避：基础延迟按 2^attempt 递增；ECONNREFUSED、HTTP 显式 Retry-After 与其它错误保持原退避。 */
function retryBackoffMs(err: unknown, baseDelayMs: number, attempts: number): number {
  return isReconnectableDrop(err) ? baseDelayMs * 2 ** Math.min(attempts, 3) : baseDelayMs;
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
  const backoffMs = retryBackoffMs(err, classified.retryDelayMs, attempts);
  if (err instanceof LLMHttpError) {
    noteProviderRetry(state.activeProvider.id, err.status, backoffMs, retry, err.message);
  }
  trace.startStep({ traceId, turn, attempt: attempts + 1, parentId: opts.parentStepId, type: 'system', name: 'retry-policy' }).finish({
    outputSummary: `${classified.code}: ${retry ? 'retry' : 'stop'}${retry ? ` after ${backoffMs}ms` : ''}`,
    errorCategory: classified.category,
    errorCode: classified.code,
    retryable: retry,
    retryDelayMs: backoffMs,
  });
  if (retry) await abortableDelay(backoffMs, opts.signal);
  return retry ? 'retry' : 'fail';
}

/** provider 报上下文溢出：只做一次 last-resort 摘要，压缩后重试同一线路。 */
export async function* compactOnOverflow(input: AttemptInput & { err: unknown }): AsyncGenerator<AgentEvent, boolean> {
  const { ctx, state } = input;
  const { opts, stream, meter, trace, traceId, turn } = ctx;
  try {
    const window = ctx.contextWindow();
    const request = compactRequestFor(opts, ctx.systemPrompt, input.toolsForCall);
    const compacted = await opts.compactFn?.(
      ctx.llmCtx.history,
      window,
      opts.signal,
      (billed) => {
        meter.input += billed.input;
        meter.output += billed.output;
        meter.cost += billed.cost;
        opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
      },
      request,
    );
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
