import { randomUUID } from 'node:crypto';
import type { PluginContext, ProviderDef, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { PARALLEL_SYSTEM_PROMPT } from './prompt';
import type { ParallelRuntime } from './runtime';
import { makeRunner } from './sdk';
import { composeDependencyContext } from './tasks';
import type { NormalizedParallelTask, ParallelTaskResult } from './types';

export interface TaskRunDeps {
  ctx: PluginContext;
  runtime: ParallelRuntime;
  tctx: ToolContext;
  routing: Record<string, string>;
  fallbackProvider: ProviderDef;
  toolsFor(task: NormalizedParallelTask): ToolDef[];
  budgetShares: (number | undefined)[];
  byId: Map<string, ParallelTaskResult>;
  total: number;
}

interface TaskOutcome {
  answer: string;
  usage: { input: number; output: number };
  cost: number;
  toolCalls: number;
  error?: string;
  cancelled: boolean;
}

function progressExtra(deps: TaskRunDeps, task: NormalizedParallelTask) {
  return { sessionId: deps.tctx.sessionId, total: deps.total, index: task.index };
}

function dependencyFailure(task: NormalizedParallelTask, byId: Map<string, ParallelTaskResult>): ParallelTaskResult | undefined {
  const failed = task.dependsOn.map((dependency) => byId.get(dependency)).find((dependency) => !dependency?.ok);
  if (!failed) return undefined;
  return {
    taskId: task.id,
    objective: task.objective,
    ok: false,
    error: `依赖任务未成功: ${failed.taskId}${failed.error ? `（${failed.error}）` : ''}`,
    cancelled: failed.cancelled === true,
    dependsOn: task.dependsOn,
    toolCalls: 0,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    traceId: '',
  };
}

function failedResult(
  task: NormalizedParallelTask,
  traceId: string,
  error: string,
  outcome: Pick<TaskOutcome, 'usage' | 'cost' | 'toolCalls' | 'cancelled'>,
): ParallelTaskResult {
  return {
    taskId: task.id,
    objective: task.objective,
    ok: false,
    dependsOn: task.dependsOn,
    error: `并行子任务失败: ${error}`,
    cancelled: outcome.cancelled,
    toolCalls: outcome.toolCalls,
    tokensIn: outcome.usage.input,
    tokensOut: outcome.usage.output,
    cost: outcome.cost,
    traceId,
  };
}

function missingRunnerResult(task: NormalizedParallelTask, traceId: string): ParallelTaskResult {
  return {
    taskId: task.id,
    objective: task.objective,
    ok: false,
    dependsOn: task.dependsOn,
    error: '执行循环服务（service:runner）不可用——对话引擎插件未加载',
    toolCalls: 0,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    traceId,
  };
}

function successResult(task: NormalizedParallelTask, traceId: string, outcome: TaskOutcome): ParallelTaskResult {
  return {
    taskId: task.id,
    objective: task.objective,
    ok: true,
    dependsOn: task.dependsOn,
    answer: outcome.answer.trim(),
    toolCalls: outcome.toolCalls,
    tokensIn: outcome.usage.input,
    tokensOut: outcome.usage.output,
    cost: outcome.cost,
    traceId,
  };
}

export async function runOne(task: NormalizedParallelTask, deps: TaskRunDeps): Promise<ParallelTaskResult> {
  const blocked = dependencyFailure(task, deps.byId);
  if (blocked) {
    deps.runtime.emit('fail', task.id, task.objective, { error: blocked.error, cancelled: blocked.cancelled }, progressExtra(deps, task));
    return blocked;
  }
  const traceId = `par-${randomUUID().slice(0, 8)}`;
  const chatSvc = deps.runtime.chat();
  const route = chatSvc?.routeForTask?.(task.objective, deps.routing, chatSvc.providers);
  const provider = route?.provider ?? deps.fallbackProvider;
  const model = route?.model ?? provider.defaultModel;
  deps.runtime.emit('start', task.id, task.objective, { index: task.index, dependsOn: task.dependsOn }, progressExtra(deps, task));
  const runner = makeRunner(deps.ctx.kernel, deps.ctx.bus);
  if (!runner) {
    deps.runtime.emit('fail', task.id, task.objective, { error: 'service:runner 不可用' }, progressExtra(deps, task));
    return missingRunnerResult(task, traceId);
  }
  const outcome = await runTaskLoop(deps, task, runner, provider, model, traceId);
  if (outcome.error) {
    deps.runtime.emit(
      'fail',
      task.id,
      task.objective,
      { error: outcome.error, cancelled: outcome.cancelled, cost: outcome.cost },
      progressExtra(deps, task),
    );
    return failedResult(task, traceId, outcome.error, outcome);
  }
  deps.runtime.emit(
    'done',
    task.id,
    task.objective,
    { toolCalls: outcome.toolCalls, tokensIn: outcome.usage.input, tokensOut: outcome.usage.output, cost: outcome.cost },
    progressExtra(deps, task),
  );
  return successResult(task, traceId, outcome);
}

async function runTaskLoop(
  deps: TaskRunDeps,
  task: NormalizedParallelTask,
  runner: NonNullable<ReturnType<typeof makeRunner>>,
  provider: ProviderDef,
  model: string,
  traceId: string,
): Promise<TaskOutcome> {
  const outcome: TaskOutcome = { answer: '', usage: { input: 0, output: 0 }, cost: 0, toolCalls: 0, cancelled: false };
  const { ctx, tctx } = deps;
  try {
    for await (const ev of runner.run({
      provider,
      model,
      messages: [{ role: 'user', content: composeDependencyContext(task, deps.byId) }],
      systemPrompt: deps.runtime.withUserRules(PARALLEL_SYSTEM_PROMPT),
      tools: deps.toolsFor(task),
      traceId,
      runId: tctx.runId,
      approvalSource: 'parallel',
      maxTurns: 12,
      parentStepId: tctx.stepId,
      signal: tctx.signal,
      sessionId: tctx.sessionId,
      tenantId: tctx.tenantId,
      principalRole: tctx.principal?.role,
      sandboxRoot: tctx.sandboxRoot,
      costBudget: deps.budgetShares[task.index],
    })) {
      applyTaskEvent(ctx, ev, outcome, traceId, tctx.sessionId);
    }
  } catch (err) {
    outcome.error = err instanceof Error ? err.message : String(err);
    outcome.cancelled = tctx.signal?.aborted === true;
  }
  return outcome;
}

function applyTaskEvent(
  ctx: PluginContext,
  ev: { type: string; [key: string]: unknown },
  outcome: TaskOutcome,
  traceId: string,
  sessionId?: string,
): void {
  if (ev.type === 'delta') outcome.answer += String(ev.text ?? '');
  else if (ev.type === 'tool_result') outcome.toolCalls++;
  else if (ev.type === 'assistant_done') {
    outcome.usage = ev.usage as { input: number; output: number };
    outcome.cost = Number(ev.cost ?? 0);
  } else if (ev.type === 'approval_required') {
    ctx.bus.emit({
      type: 'approval.requested',
      traceId,
      ts: Date.now(),
      data: { approvalId: ev.approvalId, name: ev.name, summary: ev.summary, sessionId },
    });
  } else if (ev.type === 'error') {
    outcome.error = String(ev.error ?? '');
    outcome.cancelled = ev.kind === 'aborted';
  }
}
