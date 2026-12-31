/**
 * core/chat/agent-run-session.ts —— run() 会话初始化 / input 钩子门禁 / 最大轮数收尾
 * 业务语句自原 AgentRunner.run 语句边界切分；同一会话引用对象跨阶段共享，执行顺序保持不变。
 */
import type {
  AgentEvent,
  AgentHookCtx,
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  PluginBus,
  RunOptions,
  ToolCall,
  ToolDef,
  TraceStepInit,
} from '../../kernel/plugin-api';
import { classifyTask } from './agent-runtime';
import { buildInitialHistory, type RunMeter } from './agent-support';
import { profileSettings } from './profile';
import { ToolLoopBreaker } from './repeat-breaker';
import type { ApprovalBoard } from './approvals';
import { makeBasePrompt } from './prompt';
import { assembleRunTools, createCatalogSync, createEphemeralMemo, createRunAccounting } from './agent-run-helpers';
import type { ModelTurnResult, RunProgress } from './agent-model-turn';

export type RunSession = ReturnType<typeof createRunSessionTail>;
const TOOL_TIMEOUT_DEFAULT = 30_000;

export interface AgentRunnerHost {
  kernel: KernelLike;
  bus: PluginBus;
  pendingApprovals: ApprovalBoard;
  contextWindow(opts: RunOptions): number;
  createEmitHook(opts: RunOptions): (event: string, ctx: AgentHookCtx) => Promise<void>;
  syncHistory(history: LLMMessage[], cursor: { count: number }, onSync: RunOptions['onHistorySync']): void;
  emitRunEnd(summary: AgentRunSummary): void;
}

function createRunScopeBase(host: AgentRunnerHost, opts: RunOptions) {
  return {
    host,
    opts,
    meter: undefined as unknown as RunMeter,
    reportUsageStatus: undefined as unknown as (status: 'reported' | 'estimated' | 'unknown') => void,
    llmCtx: undefined as unknown as AgentHookCtx,
    compactedBefore: false,
    modelTurn: null as Extract<ModelTurnResult, { kind: 'assistant' }> | null,
    turnText: '',
    turnReasoning: '',
    collected: [] as ToolCall[],
    q: '',
    lazyResultTool: undefined as ToolDef | undefined,
    pendingHandoff: null as { role: string; objective: string } | null,
    finalTurn: false,
    issuedTools: [] as ToolDef[],
    issuedAuthorizedTools: [] as ToolDef[],
  };
}
type ScopeBase = ReturnType<typeof createRunScopeBase>;

function prepareRunInit1(s: ScopeBase) {
  const { opts } = s;
  const { provider, model, messages, traceId, signal } = opts;
  const scopedTrace = {
    startStep: (partial: TraceStepInit) => s.host.kernel.trace.startStep({ ...partial, sessionId: opts.sessionId ?? partial.sessionId }),
    stats: () => s.host.kernel.trace.stats(),
  };
  const cacheScope = opts.scope ?? traceId;
  const { maxTurns, historyEdit, useCatalog, meterForce } = profileSettings(opts, s.host.kernel.config);
  const systemPrompt = opts.systemPrompt ?? makeBasePrompt();
  const emitHook = s.host.createEmitHook(opts);
  const history: LLMMessage[] = buildInitialHistory(systemPrompt, messages, opts.contextMessages);
  const { availableTools, toolDefs, pendingResultTool } = assembleRunTools(
    s.host.kernel,
    opts,
    history,
    historyEdit,
    useCatalog,
    s.host.contextWindow(opts),
  );
  const sandboxRoot = opts.sandboxRoot ?? s.host.kernel.config.get<string>('sandboxRoot', s.host.kernel.rootDir);
  const hookMeta = {
    sandboxRoot,
    runId: opts.runId,
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
  };
  const toolTimeout = s.host.kernel.config.get<number>('agent.toolTimeoutMs', TOOL_TIMEOUT_DEFAULT);
  const scratchpad: Record<string, unknown> = {};
  return Object.assign(s, {
    provider,
    model,
    messages,
    traceId,
    signal,
    scopedTrace,
    cacheScope,
    maxTurns,
    historyEdit,
    useCatalog,
    meterForce,
    systemPrompt,
    emitHook,
    history,
    availableTools,
    toolDefs,
    pendingResultTool,
    sandboxRoot,
    hookMeta,
    toolTimeout,
    scratchpad,
  });
}

async function* runInputGate(s: ReturnType<typeof prepareRunInit1>): AsyncGenerator<AgentEvent, boolean> {
  const { toolDefs, hookMeta, emitHook, traceId, model, history, systemPrompt, scratchpad } = s;
  const inputCtx: AgentHookCtx = { traceId, turn: 0, model, history, systemPrompt, tools: toolDefs, scratchpad, ...hookMeta };
  await emitHook('agent.input.received', inputCtx);
  if (inputCtx.blocked) {
    yield { type: 'error', error: inputCtx.blockReason ?? '已被策略拦截', kind: 'policy' };
    return true;
  }
  return false;
}

function prepareRunInit2(s: ReturnType<typeof prepareRunInit1>) {
  const { opts, history, traceId, model } = s;
  const { runStats, noteToolCall } = createRunAccounting(opts);
  const emitFinish = (outcome: AgentRunSummary['outcome'], question: string, answer: string, turns: number) =>
    s.host.emitRunEnd({
      traceId,
      sessionId: opts.sessionId,
      tenantId: opts.tenantId,
      model,
      outcome,
      question: question.slice(0, 2000),
      answer: answer.slice(0, 4000),
      turns,
      cost: s.meter.cost,
      toolCalls: runStats.toolCalls,
      toolFailures: runStats.toolFailures,
      failedTools: { ...runStats.failedTools },
      denied: runStats.denied,
      ts: Date.now(),
    });
  const sync = { count: history.length };
  const syncHistory = () => s.host.syncHistory(history, sync, opts.onHistorySync);
  return Object.assign(s, { runStats, noteToolCall, emitFinish, sync, syncHistory });
}

function createRunUsageReporter(opts: RunOptions) {
  let usageStatus: 'reported' | 'estimated' | 'unknown' = 'reported';
  const reportUsageStatus = (status: typeof usageStatus) => {
    const rank = { reported: 0, estimated: 1, unknown: 2 };
    if (rank[status] > rank[usageStatus]) usageStatus = status;
    opts.onUsageStatus?.(usageStatus);
  };
  return reportUsageStatus;
}

function createRunSessionTail(s: ReturnType<typeof prepareRunInit2>) {
  const { opts, availableTools, useCatalog, history, pendingResultTool } = s;
  const meter: RunMeter = { input: 0, output: 0, cost: 0 };
  s.meter = meter;
  const reportUsageStatus = createRunUsageReporter(opts);
  const restoredCost = opts.restoredCostUsd ?? 0;
  const taskRemaining = opts.task?.costBudgetUsd === undefined ? undefined : Math.max(0, opts.task.costBudgetUsd - restoredCost);
  const costBudget = taskRemaining === undefined ? opts.costBudget : Math.min(taskRemaining, opts.costBudget ?? taskRemaining);
  const progress: RunProgress = { lastHistory: null, runReasoning: '', truncationsWithoutSave: 0, continuedAnswer: '' };
  const taskContract = opts.task;
  const deadlineAt = taskContract?.deadlineAt;
  const deadlineExpired = () => deadlineAt !== undefined && Date.now() >= deadlineAt;
  const emptyResponses = { count: 0 };
  const toolLoopBreaker = new ToolLoopBreaker(s.host.kernel.config.get<number>('agent.maxRepeatedToolCalls', 3));
  const catalogSync = createCatalogSync(opts, availableTools, useCatalog, s.host.contextWindow(opts));
  const turnOpts = createEphemeralMemo(opts);
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (!entry || entry.role === 'tool') break;
    if (entry.context?.source === 'response-fragment') progress.continuedAnswer = (entry.content ?? '') + progress.continuedAnswer;
  }
  s.lazyResultTool = pendingResultTool;
  return Object.assign(s, {
    reportUsageStatus,
    restoredCost,
    taskRemaining,
    costBudget,
    progress,
    taskContract,
    deadlineAt,
    deadlineExpired,
    emptyResponses,
    toolLoopBreaker,
    catalogSync,
    turnOpts,
  });
}

/** 准备运行会话状态并执行 input 钩子拦截（yield 拦截错误事件；返回 null 表示已阻断）。 */
export async function* prepareAgentRunSession(host: AgentRunnerHost, opts: RunOptions): AsyncGenerator<AgentEvent, RunSession | null> {
  const s1 = prepareRunInit1(createRunScopeBase(host, opts));
  const s2 = prepareRunInit2(s1);
  if (yield* runInputGate(s2)) return null;
  return createRunSessionTail(s2);
}

export async function* finishMaxTurnsPhase(s: RunSession): AsyncGenerator<AgentEvent> {
  const { syncHistory, emitHook, maxTurns, toolDefs, hookMeta, history, meter, emitFinish, traceId, model, systemPrompt, scratchpad } = s;
  const totalMaxTurns = maxTurns + (s.progress.graceExtraTurns ?? 0);
  syncHistory();
  await emitHook('agent.on_error', {
    traceId,
    turn: totalMaxTurns,
    model,
    history,
    systemPrompt,
    tools: toolDefs,
    scratchpad,
    error: `超过最大轮数 ${totalMaxTurns}，已停止`,
    ...hookMeta,
  });
  const lastUserMsg = [...history]
    .reverse()
    .find(
      (m) =>
        m.role === 'user' &&
        m.content &&
        !String(m.content).startsWith('【长期记忆】') &&
        !String(m.content).startsWith('【失败教训】') &&
        !String(m.content).startsWith('【继续】'),
    );
  s.host.kernel.budget.recordTask({
    type: classifyTask(lastUserMsg?.content ?? ''),
    turns: totalMaxTurns,
    cost: meter.cost,
    failed: true,
    ts: Date.now(),
  });
  emitFinish('max-turns', lastUserMsg?.content ?? '', '', totalMaxTurns);
  yield {
    type: 'error',
    error: `本任务已达到轮数上限（${totalMaxTurns} 轮）——已完成的工作已保存在会话中，可继续发送消息推进，或将任务拆小；长任务可调高 agent.maxTurns 配置`,
    kind: 'max-turns',
  };
}
