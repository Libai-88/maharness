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
  /** 会话级进度：收尾轮空正文的有界恢复计数与追加轮预算。 */
  progress: { emptyFinalRecoveries?: number; graceExtraTurns?: number; graceToolTurn?: number };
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

/** 空答复：收尾轮空正文先做 1 次有界恢复（追加 2 轮并重新启用工具）；否则第二次仍空或已到最后一轮 → 失败 */
async function* emptyStop(input: NoToolInput): AsyncGenerator<AgentEvent, 'terminated' | 'continue'> {
  const { kernel, opts, turn, q, history, meter, runStats, toolDefs, progress } = input;
  input.emptyResponses.count++;
  if (input.finalTurn && (progress.emptyFinalRecoveries ?? 0) < 1) {
    progress.emptyFinalRecoveries = (progress.emptyFinalRecoveries ?? 0) + 1;
    progress.graceExtraTurns = (progress.graceExtraTurns ?? 0) + 2;
    progress.graceToolTurn = turn + 1;
    history.push({
      role: 'user',
      content:
        '上一轮是收尾轮（已禁用工具），但模型没有返回任何正文。现已追加 2 轮有界恢复预算，并在下一轮重新启用工具：' +
        '若任务修改尚未完成或尚未写入文件，请立即调用编辑工具落盘并用最小相关测试验证；若修改已完成，请在恢复轮直接给出简洁最终说明。',
      context: {
        id: `integrity:${input.traceId}:${(opts.turnOffset ?? 0) + turn}`,
        source: 'response-integrity',
        scope: 'run',
        trust: 'core',
        retention: 'required',
      },
    });
    input.syncHistory();
    await opts.onCheckpoint?.((opts.turnOffset ?? 0) + turn, history, {
      ...runStats,
      costUsd: input.restoredCost + meter.cost,
      selectedCapabilities: selectedCapabilityNames(toolDefs),
      capabilityConflicts: capabilityConflicts(toolDefs),
    });
    yield { type: 'retry', reason: 'attempt', detail: '收尾轮未返回正文，已追加有界恢复轮并重新启用工具' };
    return 'continue';
  }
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
