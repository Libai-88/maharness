/**
 * core/chat/agent-model-turn.ts —— 模型轮阶段（预算压缩 / provider 链重试与故障切换 / 用量结算与截断续跑）
 * 由 AgentRunner 委托调用；业务语句自原 agent.ts 语句边界切分，行为不变。
 */
import { enabledToolNames } from './agent-runtime';
import { ModelStream } from './agent-model-stream';
import { continueIfTruncated, settleModelUsage } from './agent-model-settle';
import { PROVIDER_MAX_ATTEMPTS, runModelAttempt } from './agent-model-attempt';
import { handleModelFailure } from './agent-model-failure';
import { compactBeforeCall } from './agent-model-budget';
import { circuitOpen, noteProviderHealthy, reportProviderFailure } from './agent-provider-outcome';
import { createSendHistoryBuilder, modelBudgetHit, recordPrefixReuse, resolveToolPlan, startLlmStep } from './agent-model-plan';
import type { ModelChainState } from './agent-model-attempt';
import type {
  AgentEvent,
  AgentHookCtx,
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  PluginBus,
  ProviderDef,
  RunOptions,
  ToolCall,
  ToolDef,
  TraceLike,
} from '../../kernel/plugin-api';
import { resolveFallbackModel, type RunMeter, type RunStats } from './agent-support';
import { isProviderCircuitOpen } from './provider-health';
import type { ApprovalBoard } from './approvals';

export interface AgentRunnerHost {
  kernel: KernelLike;
  bus: PluginBus;
  pendingApprovals: ApprovalBoard;
  contextWindow(opts: RunOptions): number;
  createEmitHook(opts: RunOptions): (event: string, ctx: AgentHookCtx) => Promise<void>;
  syncHistory(history: LLMMessage[], cursor: { count: number }, onSync: RunOptions['onHistorySync']): void;
  emitRunEnd(summary: AgentRunSummary): void;
}

export interface RunProgress {
  lastHistory: { role?: string; content?: string | null; tool_calls?: LLMMessage['tool_calls']; tool_call_id?: string }[] | null;
  runReasoning: string;
  truncationsWithoutSave: number;
  continuedAnswer: string;
  emptyTruncationRecoveries?: number;
  outputBudgetBoost?: number;
  /** finalTurn 收尾轮空正文的有界恢复次数（最多 1 次）。 */
  emptyFinalRecoveries?: number;
  /** 空正文恢复额外追加的轮数预算。 */
  graceExtraTurns?: number;
  /** 恢复轮中允许重新启用工具的那一轮（等于当前 turn 时不受 finalTurn 禁工具约束）。 */
  graceToolTurn?: number;
}

export interface ModelTurnInput {
  opts: RunOptions;
  provider: ProviderDef;
  model: string;
  traceId: string;
  signal?: AbortSignal;
  history: LLMMessage[];
  llmCtx: AgentHookCtx;
  systemPrompt: string;
  scratchpad: Record<string, unknown>;
  hookMeta: { sandboxRoot: string; runId?: string; sessionId?: string; tenantId?: string };
  toolDefs: ToolDef[];
  runStats: RunStats;
  meter: RunMeter;
  progress: RunProgress;
  meterForce?: boolean;
  trace: TraceLike;
  emitHook: (event: string, ctx: AgentHookCtx) => Promise<void>;
  syncHistory: () => void;
  sync: { count: number };
  reportUsageStatus: (status: 'reported' | 'estimated' | 'unknown') => void;
  costBudget?: number;
  restoredCost: number;
  maxTurns: number;
  turn: number;
  compactedBefore?: boolean;
}

export type ModelTurnResult =
  | { kind: 'terminated' }
  | { kind: 'continue' }
  | {
      kind: 'assistant';
      text: string;
      reasoning: string;
      collected: ToolCall[];
      finalTurn: boolean;
      issuedTools: ToolDef[];
      issuedAuthorizedTools: ToolDef[];
    };

async function prepareModelTurnBase(host: AgentRunnerHost, input: ModelTurnInput) {
  const { llmCtx, opts, turn, maxTurns, provider, model, systemPrompt, toolDefs, meter, progress } = input;
  const effectiveMaxTurns = maxTurns + (progress.graceExtraTurns ?? 0);
  const allowTools = progress.graceToolTurn === turn;
  const { issuedTools, issuedAuthorizedTools, schemas, schemasForCall, toolsForCall, finalTurn } = resolveToolPlan(
    llmCtx,
    opts,
    turn,
    effectiveMaxTurns,
    allowTools,
  );
  const compactedInBudget = await compactBeforeCall({
    opts,
    provider,
    model,
    history: llmCtx.history,
    systemPrompt,
    toolDefs,
    schemas,
    meter,
    contextWindow: host.contextWindow(opts),
    turn,
    callableTools: enabledToolNames(toolDefs),
  });
  return {
    input,
    issuedTools,
    issuedAuthorizedTools,
    schemasForCall,
    toolsForCall,
    finalTurn,
    compactedBefore: compactedInBudget || (input.compactedBefore ?? false),
  };
}
type PreparedModelTurn = Awaited<ReturnType<typeof prepareModelTurnBase>>;

function createModelTurnState(base: PreparedModelTurn) {
  const { input } = base;
  const { provider, model } = input;
  return {
    ...base,
    providerChain: [provider, ...(input.opts.fallbackProviders ?? [])],
    activeProvider: provider as ProviderDef,
    activeModel: model,
    step: startLlmStep(input.trace, input.opts, provider, model, input.traceId, input.turn),
    overflowCompacted: false,
    stream: new ModelStream(),
    cachePlanRef: {} as { current?: NonNullable<Parameters<typeof settleModelUsage>[0]['cachePlan']> },
    sendHistory: undefined as unknown as LLMMessage[],
    lastErr: undefined as unknown,
    state: undefined as unknown as ModelChainState,
    ok: false,
    chainModel: '',
    buildSendHistory: undefined as unknown as ReturnType<typeof createSendHistoryBuilder>,
  };
}
type ModelTurnState = ReturnType<typeof createModelTurnState>;

function makeSendHistoryBuilder(host: AgentRunnerHost, m: ModelTurnState) {
  const { input } = m;
  const buildSendHistory = createSendHistoryBuilder({
    kernel: host.kernel,
    opts: input.opts,
    history: input.llmCtx.history,
    provider: m.activeProvider,
    turn: input.turn,
    maxTurns: input.maxTurns,
    schemasForCall: m.schemasForCall,
    callableTools: enabledToolNames(input.toolDefs),
    meter: input.meter,
    meterForce: input.meterForce,
    restoredCost: input.restoredCost,
    costBudget: input.costBudget,
    runStats: input.runStats,
  });
  return buildSendHistory;
}

function initChainSendHistory(host: AgentRunnerHost, m: ModelTurnState) {
  m.buildSendHistory = makeSendHistoryBuilder(host, m);
  m.sendHistory = m.buildSendHistory();
  recordPrefixReuse(host.kernel.cache, m.input.progress, m.sendHistory);
}

async function* runProviderAttempts(host: AgentRunnerHost, m: ModelTurnState): AsyncGenerator<AgentEvent, boolean> {
  let ok = false;
  for (let attempts = 0; attempts < PROVIDER_MAX_ATTEMPTS && !ok; attempts++) {
    if ((m.input.costBudget !== undefined && m.input.meter.cost >= m.input.costBudget) || m.input.opts.availableBudget?.() === 0)
      throw new Error('成本预算已耗尽');
    if (attempts > 0) {
      // C1 重试状态残留：进入新 attempt 前清空上次失败流的半截状态，并告知前端重新累积。
      m.stream.resetAll();
      yield { type: 'retry', reason: 'attempt', detail: '这条线路刚才没接上，再试一次' };
    }
    const outcome = yield* runModelAttempt({
      ctx: {
        opts: m.input.opts,
        kernel: host.kernel,
        traceId: m.input.traceId,
        turn: m.input.turn,
        llmCtx: m.input.llmCtx,
        systemPrompt: m.input.systemPrompt,
        runStats: m.input.runStats,
        meter: m.input.meter,
        progress: m.input.progress,
        trace: m.input.trace,
        sync: m.input.sync,
        reportUsageStatus: m.input.reportUsageStatus,
        costBudget: m.input.costBudget,
        stream: m.stream,
        contextWindow: () => host.contextWindow(m.input.opts),
        buildSendHistory: m.buildSendHistory,
        finalTurn: m.finalTurn,
        cachePlanRef: m.cachePlanRef,
      },
      state: m.state,
      chainModel: m.chainModel,
      attempts,
      toolsForCall: m.toolsForCall,
      schemasForCall: m.schemasForCall,
    });
    // 溢出压缩会换掉发送序列；失败结算会写 lastErr 与溢出标记。
    m.sendHistory = m.state.sendHistory;
    m.lastErr = m.state.lastErr;
    m.overflowCompacted = m.state.overflowCompacted;
    if (outcome === 'ok') ok = true;
    else if (outcome === 'fail') break;
  }
  return ok;
}

async function* runSingleProvider(
  host: AgentRunnerHost,
  m: ModelTurnState,
  pi: number,
): AsyncGenerator<AgentEvent, 'skip' | 'ok' | 'failed'> {
  m.activeProvider = m.providerChain[pi];
  m.chainModel = pi === 0 ? m.input.model : resolveFallbackModel(m.activeProvider, m.input.model);
  m.activeModel = m.chainModel;
  if (isProviderCircuitOpen(m.activeProvider.id)) {
    if (
      yield* circuitOpen({
        opts: m.input.opts,
        traceId: m.input.traceId,
        turn: m.input.turn,
        providerChain: m.providerChain,
        pi,
        activeProvider: m.activeProvider,
        trace: m.input.trace,
      })
    )
      return 'skip';
  }
  m.state = {
    sendHistory: m.sendHistory,
    activeProvider: m.activeProvider,
    activeModel: m.activeModel,
    lastErr: undefined,
    overflowCompacted: m.overflowCompacted,
    ...(m.input.compactedBefore ? { cacheChangeHint: 'compaction' } : {}),
  };
  m.lastErr = undefined;
  m.ok = yield* runProviderAttempts(host, m);
  if (m.ok) {
    noteProviderHealthy(host.bus, m.activeProvider.id);
    return 'ok';
  }
  yield* reportProviderFailure({
    kernel: host.kernel,
    bus: host.bus,
    opts: m.input.opts,
    traceId: m.input.traceId,
    turn: m.input.turn,
    providerChain: m.providerChain,
    pi,
    activeProvider: m.activeProvider,
    model: m.input.model,
    lastErr: m.lastErr,
    stream: m.stream,
    trace: m.input.trace,
  });
  return 'failed';
}

async function* runProviderChain(host: AgentRunnerHost, m: ModelTurnState): AsyncGenerator<AgentEvent, ModelTurnResult | undefined> {
  try {
    initChainSendHistory(host, m);
    for (let pi = 0; pi < m.providerChain.length; pi++) {
      const res = yield* runSingleProvider(host, m, pi);
      if (res === 'ok') break;
    }
    return undefined;
  } catch (err) {
    return yield* handleModelFailure({
      opts: m.input.opts,
      traceId: m.input.traceId,
      turn: m.input.turn,
      model: m.input.model,
      history: m.input.history,
      systemPrompt: m.input.systemPrompt,
      toolDefs: m.input.toolDefs,
      scratchpad: m.input.scratchpad,
      hookMeta: m.input.hookMeta,
      emitHook: m.input.emitHook,
      step: m.step,
      activeProvider: m.activeProvider,
      activeModel: m.activeModel,
      syncHistory: m.input.syncHistory,
      runStats: m.input.runStats,
      restoredCost: m.input.restoredCost,
      meter: m.input.meter,
      error: err,
    });
  }
}

/** 执行一次模型轮调用（供 AgentRunner 委托）。 */
export async function* runModelTurn(host: AgentRunnerHost, input: ModelTurnInput): AsyncGenerator<AgentEvent, ModelTurnResult> {
  const m = createModelTurnState(await prepareModelTurnBase(host, input));
  if (yield* modelBudgetHit(input.opts, input.costBudget, input.meter)) return { kind: 'terminated' };
  const failResult = yield* runProviderChain(host, m);
  if (failResult !== undefined) return failResult;

  settleModelUsage({
    kernel: host.kernel,
    opts: m.input.opts,
    traceId: m.input.traceId,
    turn: m.input.turn,
    activeProvider: m.activeProvider,
    activeModel: m.activeModel,
    stream: m.stream,
    meter: m.input.meter,
    progress: m.input.progress,
    step: m.step,
    reportUsageStatus: m.input.reportUsageStatus,
    cachePlan: m.cachePlanRef.current,
  });
  const truncated = yield* continueIfTruncated({
    kernel: host.kernel,
    opts: m.input.opts,
    traceId: m.input.traceId,
    turn: m.input.turn,
    activeProvider: m.activeProvider,
    activeModel: m.activeModel,
    stream: m.stream,
    meter: m.input.meter,
    progress: m.input.progress,
    history: m.input.history,
    runStats: m.input.runStats,
    toolDefs: m.input.toolDefs,
    restoredCost: m.input.restoredCost,
    syncHistory: m.input.syncHistory,
  });
  if (truncated !== null) return truncated === 'continue' ? { kind: 'continue' } : { kind: 'terminated' };
  return {
    kind: 'assistant',
    text: m.stream.text,
    reasoning: m.stream.reasoning,
    collected: m.stream.collected,
    finalTurn: m.finalTurn,
    issuedTools: m.issuedTools,
    issuedAuthorizedTools: m.issuedAuthorizedTools,
  };
}
