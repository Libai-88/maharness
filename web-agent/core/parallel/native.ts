import { randomUUID } from 'node:crypto';
import type { PluginContext, ProviderDef, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { publishTaskResult } from './publish';
import type { ParallelRuntime } from './runtime';
import { DELEGATION_TOOL_NAMES, makeRunner, READ_ONLY_TOOL_NAMES, reserveBudget } from './sdk';
import { aggregateParallelResults, skippedResult } from './tasks';
import { runOne, type TaskRunDeps } from './task-runner';
import {
  MAX_PARALLEL_ACTIVE,
  type Blackboard,
  type NormalizedParallelTask,
  type ParallelAggregate,
  type ParallelTaskResult,
} from './types';

type BudgetReservation = ReturnType<typeof reserveBudget>;

interface NativePlan {
  ctx: PluginContext;
  runtime: ParallelRuntime;
  tctx: ToolContext;
  tasks: NormalizedParallelTask[];
  waves: string[][];
  toolsFor(task: NormalizedParallelTask): ToolDef[];
  fallbackProvider: ProviderDef;
  routing: Record<string, string>;
  blackboard?: Blackboard;
  budgetShares: (number | undefined)[];
  reservation?: BudgetReservation;
  batchId: string;
  batchKey: string;
  results: (ParallelTaskResult | undefined)[];
  byId: Map<string, ParallelTaskResult>;
  releaseSlots: () => void;
}

export interface NativeRunResult {
  aggregate: ParallelAggregate;
  batchId: string;
  blackboardPrefix?: string;
  summary: string;
}

export async function runNativeWaves(
  ctx: PluginContext,
  runtime: ParallelRuntime,
  tasks: NormalizedParallelTask[],
  waves: string[][],
  tctx: ToolContext,
): Promise<NativeRunResult | { error: string }> {
  const plan = setupNativeRun(ctx, runtime, tasks, waves, tctx);
  if ('error' in plan) return plan;
  try {
    await runWaves(plan);
  } finally {
    plan.releaseSlots();
  }
  return finalize(plan);
}

function setupNativeRun(
  ctx: PluginContext,
  runtime: ParallelRuntime,
  tasks: NormalizedParallelTask[],
  waves: string[][],
  tctx: ToolContext,
): NativePlan | { error: string } {
  const fallbackProvider = runtime.chat()?.providers?.[0];
  if (!fallbackProvider) return { error: 'chat 服务不可用（未配置 LLM Provider 或对话引擎未加载），无法并行委派' };
  const routing = ctx.config.get<Record<string, string>>('agent.modelRouting', {});
  if (!makeRunner(ctx.kernel, ctx.bus)) {
    return { error: '执行循环服务（service:runner）不可用——对话引擎插件未加载，无法并行委派' };
  }
  const quota = ctx.kernel.budget.consumeSubagentQuota(tctx.sessionId ?? '');
  if (!quota.allowed) return { error: `子代理配额不足（10 分钟窗口内限额，剩余 ${quota.remaining}）。请减少委派频率或稍后再试。` };
  const allTools = ctx.kernel.plugins
    .capabilities('tool')
    .map((c) => c.tool)
    .filter((tool) => !DELEGATION_TOOL_NAMES.has(tool.name));
  let blackboard: Blackboard | undefined;
  const blackboardDep = ctx.inject('service:blackboard', (value) => {
    blackboard = value as Blackboard | undefined;
  });
  blackboard = blackboardDep.value as Blackboard | undefined;
  const releaseSlots = ctx.kernel.budget.reserveSubagentSlots(tasks.length);
  if (!releaseSlots) {
    quota.refund?.();
    return { error: `并行资源繁忙：当前最多同时运行 ${MAX_PARALLEL_ACTIVE} 个子任务；本批次未启动，配额已退还。` };
  }
  const remainingBudget = (tctx as ToolContext & { remainingBudget?: number }).remainingBudget;
  const reservation = remainingBudget === undefined ? undefined : reserveBudget(remainingBudget, tasks.length);
  const batchId = randomUUID().slice(0, 8);
  return {
    ctx,
    runtime,
    tctx,
    tasks,
    waves,
    toolsFor: (task) => (task.tools === 'all' ? allTools : allTools.filter((tool) => READ_ONLY_TOOL_NAMES.has(tool.name))),
    fallbackProvider,
    routing,
    blackboard,
    budgetShares: reservation?.shares ?? Array.from({ length: tasks.length }, () => undefined),
    reservation,
    batchId,
    batchKey: `parallel:${batchId}`,
    results: new Array(tasks.length),
    byId: new Map<string, ParallelTaskResult>(),
    releaseSlots,
  };
}

function taskDeps(plan: NativePlan): TaskRunDeps {
  return {
    ctx: plan.ctx,
    runtime: plan.runtime,
    tctx: plan.tctx,
    routing: plan.routing,
    fallbackProvider: plan.fallbackProvider,
    toolsFor: plan.toolsFor,
    budgetShares: plan.budgetShares,
    byId: plan.byId,
    total: plan.tasks.length,
  };
}

async function runWaves(plan: NativePlan): Promise<void> {
  for (const wave of plan.waves) {
    const waveTasks = wave
      .map((id) => plan.tasks.find((task) => task.id === id))
      .filter((task): task is NormalizedParallelTask => Boolean(task));
    const settled = await Promise.all(
      waveTasks.map(async (task) => {
        try {
          return { task, result: await runOne(task, taskDeps(plan)) };
        } catch (err) {
          const result: ParallelTaskResult = {
            taskId: task.id,
            objective: task.objective,
            ok: false,
            dependsOn: task.dependsOn,
            error: `内部异常: ${err instanceof Error ? err.message : String(err)}`,
            toolCalls: 0,
            tokensIn: 0,
            tokensOut: 0,
            cost: 0,
            traceId: '',
          };
          plan.runtime.emit(
            'fail',
            task.id,
            task.objective,
            { error: result.error },
            { sessionId: plan.tctx.sessionId, total: plan.tasks.length, index: task.index },
          );
          return { task, result };
        }
      }),
    );
    for (const { task, result } of settled) {
      plan.results[task.index] = result;
      plan.byId.set(task.id, result);
      publishTaskResult(plan.blackboard, plan.tctx.sessionId ?? '_default', plan.tctx.tenantId, plan.batchId, plan.batchKey, task, result);
    }
  }
}

function finalize(plan: NativePlan): NativeRunResult {
  const completed = plan.tasks.map((task, index) => plan.results[index] ?? skippedResult(task));
  if (plan.reservation) {
    for (const [index, result] of completed.entries()) plan.reservation.settle(index, Number(result.cost ?? 0));
  }
  const aggregate = aggregateParallelResults(completed);
  return {
    aggregate,
    batchId: plan.batchId,
    blackboardPrefix: plan.blackboard ? plan.batchKey : undefined,
    summary: aggregate.results
      .map((result, index) => {
        const dependency = Array.isArray(result.dependsOn) && result.dependsOn.length ? ` [依赖 ${result.dependsOn.join(', ')}]` : '';
        return `${index + 1}.${dependency} ${result.objective} → ${result.ok ? '完成' : result.cancelled ? '取消' : '失败'}`;
      })
      .join('\n'),
  };
}
