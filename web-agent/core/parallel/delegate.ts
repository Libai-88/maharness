import type { ToolContext } from '../../kernel/plugin-api';
import { PARALLEL_SYSTEM_PROMPT } from './prompt';
import { aggregateParallelResults, composeDependencyContext, splitBudget } from './tasks';
import type { NormalizedParallelTask, ParallelAggregate, ParallelTaskResult } from './types';

/** tctx.delegate 分支：按 wave 并发，依赖结论注入，不消耗本地配额。 */
export async function runDelegatedWaves(tctx: ToolContext, tasks: NormalizedParallelTask[], waves: string[][]): Promise<ParallelAggregate> {
  const delegate = tctx.delegate;
  if (!delegate) return aggregateParallelResults([]);
  const byId = new Map<string, ParallelTaskResult>();
  const shares = splitBudget(tctx.remainingBudget, tasks.length);
  for (const wave of waves) {
    const results = await Promise.all(
      wave.map(async (id) => {
        const task = tasks.find((candidate) => candidate.id === id);
        if (!task) return { taskId: id, objective: '', ok: false, error: '任务不存在', cost: 0 };
        if (task.dependsOn.some((dependency) => !byId.get(dependency)?.ok))
          return { taskId: id, objective: task.objective, ok: false, error: '依赖任务未成功', cost: 0 };
        try {
          const result = await delegate(
            {
              objective: composeDependencyContext(task, byId),
              tools: task.tools === 'all' ? 'all' : 'read',
              instructions: PARALLEL_SYSTEM_PROMPT,
              maxTurns: 12,
              budgetUsd: shares[task.index],
              plugins: task.plugins,
            },
            tctx.signal,
          );
          return { ...result, taskId: id, objective: task.objective, ok: !result.error };
        } catch (error) {
          return {
            taskId: id,
            objective: task.objective,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            cost: 0,
          };
        }
      }),
    );
    for (const result of results) byId.set(result.taskId, result);
  }
  return aggregateParallelResults(tasks.map((t) => byId.get(t.id)).filter((r): r is ParallelTaskResult => Boolean(r)));
}
