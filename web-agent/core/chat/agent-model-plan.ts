/**
 * agent-model-plan.ts —— 本轮模型调用的工具面、发送序列与前置闸门。
 * 从 AgentRunner.callModelTurn 抽出：finalTurn 判定、schema 生成与 withMeter 包装顺序不变。
 */
import type { AgentEvent, LLMMessage, ProviderDef, RunOptions, StepHandle, ToolDef, TraceStepInit } from '../../kernel/plugin-api';
import type { CompactRequestContext } from './compact';
import { sharedPrefixTokens } from './agent-runtime';
import { withMeter } from './meter';
import { isFinalTurn } from './final-turn';
import type { RunMeter, RunStats } from './agent-support';

export interface ToolPlan {
  issuedTools: ToolDef[];
  issuedAuthorizedTools: ToolDef[];
  schemas: { name: string; description: string; parameters: ToolDef['parameters'] }[];
  schemasForCall: ToolPlan['schemas'];
  toolsForCall: ToolDef[];
  finalTurn: boolean;
}

/**
 * 本轮工具面：最后一轮用 tool_choice:'none' 禁用工具，但工具目录/schema 仍随请求发送，
 * 避免把已经缓存好的 tools 前缀整体改掉（前缀稳定工程的最后一处关键改动）。
 * 不支持 tool_choice 的旧 Provider 测试替身由 runModelAttempt 按能力回退为空目录。
 */
export function resolveToolPlan(
  llmCtx: { tools: ToolDef[] },
  opts: RunOptions,
  turn: number,
  maxTurns: number,
  allowTools = false,
): ToolPlan {
  const issuedTools = [...llmCtx.tools];
  const issuedAuthorizedTools = [...(opts.resolveTools?.() ?? opts.tools ?? issuedTools)];
  const schemas = issuedTools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  const finalTurn = allowTools ? false : isFinalTurn(turn, maxTurns, opts.resumeRemaining);
  return {
    issuedTools,
    issuedAuthorizedTools,
    schemas,
    schemasForCall: schemas,
    toolsForCall: llmCtx.tools,
    finalTurn,
  };
}

/** 压缩请求复用主请求前缀所需上下文（同一 system/tools/reasoningEffort 与 lineage）。 */
export function compactRequestFor(opts: RunOptions, systemPrompt: string, tools: ToolDef[]): CompactRequestContext {
  return {
    systemPrompt,
    tools,
    ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.promptCacheLineage ? { promptCacheLineage: opts.promptCacheLineage } : {}),
  };
}

/** 进入模型调用前的预算闸：额度已耗尽就发事件并终止。返回 true 表示本轮结束。 */
export function* modelBudgetHit(opts: RunOptions, costBudget: number | undefined, meter: RunMeter): Generator<AgentEvent, boolean> {
  if (!((costBudget !== undefined && meter.cost >= costBudget) || opts.availableBudget?.() === 0)) return false;
  yield { type: 'budget_hit', cost: meter.cost, budget: costBudget ?? meter.cost };
  yield { type: 'error', error: '成本预算已耗尽', kind: 'budget' };
  return true;
}

/** 开启一个 llm_call trace step（failover 途中名称会再被最终线路覆盖）。 */
export function startLlmStep(
  trace: { startStep: (init: TraceStepInit) => StepHandle },
  opts: RunOptions,
  provider: ProviderDef,
  model: string,
  traceId: string,
  turn: number,
): StepHandle {
  return trace.startStep({
    traceId,
    sessionId: opts.sessionId,
    turn,
    type: 'llm_call',
    name: `${provider.id}/${model}`,
    parentId: opts.parentStepId,
  });
}

/** L3 前缀复用统计：与上一轮调用共享的公共前缀 token，并刷新快照。 */
export function recordPrefixReuse(
  cache: { recordPrefixRepeat: (tokens: number) => void },
  progress: {
    lastHistory: { role?: string; content?: string | null; tool_calls?: LLMMessage['tool_calls']; tool_call_id?: string }[] | null;
  },
  sendHistory: LLMMessage[],
): void {
  if (progress.lastHistory) {
    const shared = sharedPrefixTokens(progress.lastHistory, sendHistory);
    if (shared > 0) cache.recordPrefixRepeat(shared);
  }
  progress.lastHistory = sendHistory.map((m) => ({
    role: m.role,
    content: m.content,
    tool_calls: m.tool_calls,
    tool_call_id: m.tool_call_id,
  }));
}

export interface SendHistoryInput {
  kernel: Parameters<typeof withMeter>[2];
  opts: RunOptions;
  history: LLMMessage[];
  provider: ProviderDef;
  turn: number;
  maxTurns: number;
  schemasForCall: ToolPlan['schemas'];
  /** 当前可调用工具名（payload ∪ catalog enabled）：条件 persona 激活以“能调用”为准，而非“在 payload 里”。 */
  callableTools?: readonly string[];
  meter: RunMeter;
  meterForce?: boolean;
  restoredCost: number;
  costBudget?: number;
  runStats: RunStats;
}

/** 取本次请求的尾部临时上下文（永不写回 history；顺序：激活 persona → 时钟等）。 */
export function ephemeralMessagesFor(opts: RunOptions, turn: number, history: LLMMessage[], activeTools: readonly string[]): LLMMessage[] {
  return opts.ephemeralContext?.({ turn, history, activeTools }) ?? [];
}

/** 构造发送序列：history → 尾部临时上下文（ephemeral，每请求重新生成）→ withMeter（唯一动态尾）。 */
export function createSendHistoryBuilder(input: SendHistoryInput): () => LLMMessage[] {
  return () =>
    withMeter(
      [
        ...input.history,
        ...ephemeralMessagesFor(
          input.opts,
          input.turn,
          input.history,
          input.callableTools ?? input.schemasForCall.map((tool) => tool.name),
        ),
      ],
      {
        turn: input.turn + 1,
        turnOffset: input.opts.turnOffset,
        maxTurns: input.maxTurns,
        history: input.history,
        schemas: input.schemasForCall,
        provider: input.provider,
        costUsd: input.restoredCost + input.meter.cost,
        budgetUsd: input.costBudget,
        toolCalls: input.runStats.toolResults.length,
        startedAt: input.opts.startedAt,
      },
      input.kernel,
      input.meterForce,
    );
}
