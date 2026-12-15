/**
 * agent-model-attempt.ts —— 单条 provider 线路的一次模型尝试（含失败结算与重试判定）。
 * 从 AgentRunner.callModelTurn 抽出；控制流、事件文案与计费顺序保持不变。
 */
import type { AgentEvent, LLMMessage, ProviderDef, RunOptions, StepHandle, ToolDef, TraceStepInit } from '../../kernel/plugin-api';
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
import { estimateCost } from './provider';
import { abortableDelay } from './tool-executor';
import { isAbortError, TaskStoppedError } from './provider-health';
import type { RunMeter, RunStats } from './agent-support';
import type { ModelStream } from './agent-model-stream';

export interface ModelChainState {
  sendHistory: LLMMessage[];
  activeProvider: ProviderDef;
  activeModel: string;
  lastErr: unknown;
  overflowCompacted: boolean;
}

export interface AttemptContext {
  opts: RunOptions;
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
}

export interface AttemptInput {
  ctx: AttemptContext;
  state: ModelChainState;
  chainModel: string;
  attempts: number;
  toolsForCall: ToolDef[];
  schemasForCall: { name: string; description: string; parameters: ToolDef['parameters'] }[];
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
      opts.onModelInput?.({
        diagnostics: {
          ...describeModelInput(state.sendHistory, schemasForCall, state.activeProvider.tokenizer),
          capabilityRevision: opts.capabilityRevision?.(),
        },
        usage: {
          inputTokens:
            countMessageTokens(state.sendHistory, state.activeProvider.tokenizer) + estimateTokens(JSON.stringify(schemasForCall)),
          window,
          outputReserve: outputBudget.limit,
          outputLimitSource: outputBudget.source,
        },
        turn: (opts.turnOffset ?? 0) + ctx.turn,
        providerId: state.activeProvider.id,
        model: chainModel,
        messages: state.sendHistory,
        tools: schemasForCall,
      });
      for await (const chunk of callModel(state.activeProvider, state.sendHistory, {
        model: chainModel,
        tools: toolsForCall,
        signal: opts.signal,
        responseFormat: opts.responseFormat,
        maxTokens: outputBudget.limit,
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
    meter.cost += estimateCost(state.activeProvider, billed.input, billed.output, state.activeModel);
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
