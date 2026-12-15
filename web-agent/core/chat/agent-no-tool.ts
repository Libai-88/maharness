/**
 * agent-no-tool.ts —— 模型本轮没有发起工具调用时的收尾判定：
 * 截止时间 / 补充消息 / 空答复重试 / 正常答复。从 AgentRunner.run 抽出，控制流不变。
 */
import type {
  AgentEvent,
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  ProviderDef,
  RunOptions,
  ToolDef,
  TraceLike,
} from '../../kernel/plugin-api';
import { capabilityConflicts, classifyTask, selectedCapabilityNames } from './agent-runtime';
import { finishAnswer } from './agent-finish';
import type { RunMeter, RunStats } from './agent-support';

export interface NoToolInput {
  kernel: KernelLike;
  opts: RunOptions;
  traceId: string;
  turn: number;
  maxTurns: number;
  finalTurn: boolean;
  q: string;
  text: string;
  history: LLMMessage[];
  llmHistory: LLMMessage[];
  provider: ProviderDef;
  model: string;
  systemPrompt: string;
  cacheScope: string;
  sandboxRoot: string;
  deadlineAt?: number;
  meter: RunMeter;
  runStats: RunStats;
  toolDefs: ToolDef[];
  reasoning: string;
  emptyResponses: { count: number };
  restoredCost: number;
  trace: TraceLike;
  emitFinish: (outcome: AgentRunSummary['outcome'], question: string, answer: string, turns: number) => void;
  syncHistory: () => void;
}

const deadlineText = (deadlineAt: number) => new Date(deadlineAt).toISOString();

/** 截止时间到了：记一次失败任务并告知前端 */
function* deadlineStop(input: NoToolInput, deadlineAt: number): Generator<AgentEvent, 'terminated'> {
  const { kernel, opts, turn, q, text, meter } = input;
  const error = `任务已超过截止时间（${deadlineText(deadlineAt)}）`;
  kernel.budget.recordTask({ type: classifyTask(q), turns: turn + 1, cost: meter.cost, failed: true, ts: Date.now() });
  yield {
    type: 'task_failed',
    objective: opts.task?.objective ?? '',
    checks: [{ ok: false, reason: error }],
    evidence: [{ source: 'deadline', detail: error }],
  };
  input.emitFinish('failed', q, text, turn + 1);
  yield { type: 'error', error, kind: 'deadline' };
  return 'terminated';
}

/** 空答复：第二次仍空或已到最后一轮 → 失败；否则注入提醒并重试 */
async function* emptyStop(input: NoToolInput): AsyncGenerator<AgentEvent, 'terminated' | 'continue'> {
  const { kernel, opts, turn, q, history, meter, runStats, toolDefs } = input;
  input.emptyResponses.count++;
  if (input.emptyResponses.count >= 2 || turn + 1 >= input.maxTurns) {
    const error = input.finalTurn ? '最后一轮已禁用工具，模型仍未给出正文，任务未完成。' : '模型未返回正文或工具操作，任务未完成。';
    kernel.budget.recordTask({ type: classifyTask(q), turns: turn + 1, cost: meter.cost, failed: true, ts: Date.now() });
    input.emitFinish('failed', q, '', turn + 1);
    yield { type: 'error', error, kind: 'upstream', code: 'EMPTY_RESPONSE', stage: 'model' };
    return 'terminated';
  }
  history.push({ role: 'user', content: '上次没有返回正文或工具操作。请直接完成回答，或调用工具执行任务。' });
  input.syncHistory();
  await opts.onCheckpoint?.((opts.turnOffset ?? 0) + turn, history, {
    ...runStats,
    costUsd: input.restoredCost + meter.cost,
    selectedCapabilities: selectedCapabilityNames(toolDefs),
    capabilityConflicts: capabilityConflicts(toolDefs),
  });
  yield { type: 'retry', reason: 'attempt', detail: '模型没有返回结果，正在重试' };
  return 'continue';
}

export async function* finishWithoutTools(input: NoToolInput): AsyncGenerator<AgentEvent, 'terminated' | 'continue' | 'answered'> {
  const { kernel, opts, turn, q, text, history, meter, runStats } = input;
  if (input.deadlineAt !== undefined && Date.now() >= input.deadlineAt) return yield* deadlineStop(input, input.deadlineAt);
  // 补充消息只在模型调用边界交付。
  const additional = opts.takeMessages?.(history, turn) ?? [];
  if (additional.length) {
    history.push(...additional);
    yield { type: 'retry', reason: 'attempt', detail: '补充要求已送达模型' };
    return 'continue';
  }
  if (!text.trim()) return yield* emptyStop(input);
  yield* finishAnswer(kernel, {
    opts,
    traceId: input.traceId,
    text,
    q,
    turn,
    finalTurn: input.finalTurn,
    runReasoning: input.reasoning,
    llmHistory: input.llmHistory,
    provider: input.provider,
    model: input.model,
    systemPrompt: input.systemPrompt,
    cacheScope: input.cacheScope,
    sandboxRoot: input.sandboxRoot,
    meter: { input: meter.input, output: meter.output, cost: meter.cost },
    runStats,
    trace: input.trace,
    emitFinish: input.emitFinish,
    syncHistory: input.syncHistory,
  });
  return 'answered';
}
