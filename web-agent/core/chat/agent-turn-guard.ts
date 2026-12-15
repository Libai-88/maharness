/**
 * agent-turn-guard.ts —— 每轮循环入口的三道硬边界：截止时间、用户中止、成本熔断。
 * 从 AgentRunner.run 抽出，控制流不变；yield 事件，返回 true 表示本轮 run 应当终止。
 */
import type { AgentEvent, AgentRunSummary, KernelLike, RunOptions, StepHandle, TraceStepInit } from '../../kernel/plugin-api';
import { classifyTask } from './agent-runtime';
import type { RunMeter } from './agent-support';

export interface TurnTrace {
  startStep: (init: TraceStepInit) => Pick<StepHandle, 'fail'>;
}

export interface TurnGuardInput {
  kernel: KernelLike;
  opts: RunOptions;
  traceId: string;
  turn: number;
  q: string;
  meter: RunMeter;
  costBudget?: number;
  deadlineAt?: number;
  trace: TurnTrace;
  emitFinish: (outcome: AgentRunSummary['outcome'], question: string, answer: string, turns: number) => void;
}

const deadlineText = (deadlineAt: number) => new Date(deadlineAt).toISOString();

/** 截止时间到了：记一次失败任务并告知前端（返回 true 终止） */
function* deadlineStop(input: TurnGuardInput, deadlineAt: number): Generator<AgentEvent, boolean> {
  const { opts, traceId, turn, q, meter, trace } = input;
  const error = `任务已超过截止时间（${deadlineText(deadlineAt)}）`;
  trace.startStep({ traceId, turn, type: 'system', name: 'task-deadline' }).fail(error);
  input.kernel.budget.recordTask({ type: classifyTask(q), turns: turn, cost: meter.cost, failed: true, ts: Date.now() });
  yield {
    type: 'task_failed',
    objective: opts.task?.objective ?? '',
    checks: [{ ok: false, reason: error }],
    evidence: [{ source: 'deadline', detail: error }],
  };
  yield { type: 'error', error, kind: 'deadline' };
  return true;
}

/** 预算边界：累计成本 ≥ 预算（或外部可用额度为 0）→ 熔断，不再发起新 LLM 调用 */
function* budgetStop(input: TurnGuardInput, costBudget: number | undefined): Generator<AgentEvent, boolean> {
  const { opts, traceId, turn, q, meter, trace, emitFinish } = input;
  const exhaustedBudget = costBudget ?? meter.cost;
  trace
    .startStep({ traceId, turn, type: 'system', name: 'cost-breaker', parentId: opts.parentStepId })
    .fail('成本预算已耗尽', { outputSummary: `$${meter.cost.toFixed(6)} ≥ $${exhaustedBudget.toFixed(6)}，熔断停止` });
  input.kernel.budget.recordTask({ type: classifyTask(q), turns: turn + 1, cost: meter.cost, failed: true, ts: Date.now() });
  emitFinish('budget-hit', q, '', turn + 1);
  yield { type: 'budget_hit', cost: meter.cost, budget: exhaustedBudget };
  yield {
    type: 'error',
    error: `成本预算已耗尽（本次运行累计 $${meter.cost.toFixed(6)} ≥ 剩余额度 $${exhaustedBudget.toFixed(6)}），已停止。已完成的部分结果保留在会话中；如需继续请新建会话或提高预算。`,
    kind: 'budget',
  };
  return true;
}

export async function* guardTurn(input: TurnGuardInput): AsyncGenerator<AgentEvent, boolean> {
  const { opts, meter, costBudget, deadlineAt } = input;
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) return yield* deadlineStop(input, deadlineAt);
  if (opts.signal?.aborted) {
    yield { type: 'error', error: '已停止', kind: 'aborted' };
    return true;
  }
  if ((costBudget !== undefined && meter.cost >= costBudget) || opts.availableBudget?.() === 0) {
    return yield* budgetStop(input, costBudget);
  }
  return false;
}
