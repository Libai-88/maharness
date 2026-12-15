import { reserveBudget } from './sdk';
import { MAX_PARALLEL, type NormalizedParallelTask, type ParallelAggregate, type ParallelTaskResult, type ParallelTaskSpec } from './types';

/** 工具层成功语义：编排请求本身可能正常返回，但全失败不能伪装成成功工具结果。 */
export function parallelToolSucceeded(aggregate: Pick<ParallelAggregate, 'status'>): boolean {
  return aggregate.status !== 'failed';
}

/** 未执行任务的占位结果：results 与 tasks 按下标一一对应，正常不会走到 */
export function skippedResult(task: NormalizedParallelTask): ParallelTaskResult {
  return { taskId: task.id, objective: task.objective, ok: false, error: '任务未执行', dependsOn: task.dependsOn };
}

/** 校验任务标识与依赖，返回按原顺序归一化的任务；失败时给出可直接修正的中文原因。 */
export function normalizeParallelTasks(input: ParallelTaskSpec[]): { tasks?: NormalizedParallelTask[]; error?: string } {
  if (input.length < 2) return { error: '并行任务需要至少 2 个子任务（1 个请用 run_subagent）' };
  if (input.length > MAX_PARALLEL) return { error: `并行子任务最多 ${MAX_PARALLEL} 个（收到 ${input.length}）` };
  const tasks: NormalizedParallelTask[] = [];
  const ids = new Set<string>();
  for (const [index, task] of input.entries()) {
    const objective = String(task.objective ?? '').trim();
    if (!objective) return { error: `任务 ${index + 1} 缺少 objective` };
    if (objective.length > 800) return { error: `任务 ${index + 1} 的 objective 过长（≤800 字符）` };
    const id = String(task.id ?? `task-${index + 1}`).trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) return { error: `任务 id 非法: ${id}（仅字母/数字/下划线/连字符，≤32 字符）` };
    if (ids.has(id)) return { error: `任务 id 重复: ${id}` };
    ids.add(id);
    const dependsOn = Array.isArray(task.dependsOn)
      ? [...new Set(task.dependsOn.map((dependency) => String(dependency).trim()).filter(Boolean))]
      : [];
    tasks.push({
      id,
      objective,
      plugins: task.plugins,
      tools: task.tools,
      dependsOn,
      publish: task.publish !== false,
      index,
    });
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!ids.has(dependency)) return { error: `任务 ${task.id} 依赖不存在的任务: ${dependency}` };
    }
  }
  const waves = planParallelWaves(tasks);
  if (!waves) return { error: '任务依赖存在环，无法调度' };
  return { tasks };
}

/** 按依赖层级分批；同批任务互不依赖，可安全并发。返回 null 表示存在环。 */
export function planParallelWaves(tasks: { id: string; dependsOn?: string[] }[]): string[][] | null {
  const remaining = new Map(tasks.map((task) => [task.id, new Set(task.dependsOn ?? [])]));
  const waves: string[][] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.entries()]
      .filter(([, dependencies]) => [...dependencies].every((dependency) => !remaining.has(dependency)))
      .map(([id]) => id);
    if (ready.length === 0) return null;
    waves.push(ready);
    for (const id of ready) remaining.delete(id);
  }
  return waves;
}

/** 将已完成依赖的结论注入下游任务；完整对话上下文不共享。 */
export function composeDependencyContext(
  task: Pick<NormalizedParallelTask, 'objective' | 'dependsOn'>,
  results: ReadonlyMap<string, Pick<ParallelTaskResult, 'objective' | 'ok'> & { answer?: unknown }>,
): string {
  const sections: string[] = [];
  for (const dependency of task.dependsOn) {
    const result = results.get(dependency);
    if (!result?.ok) continue;
    const answer = String(result.answer ?? '')
      .trim()
      .slice(0, 3_000);
    if (!answer) continue;
    sections.push(`### ${dependency}\n目标：${result.objective}\n结论：${answer}`);
  }
  if (!sections.length) return task.objective;
  const context = sections.join('\n\n').slice(0, 8_000);
  return `${task.objective}\n\n【上游依赖结论（由并行子代理产出，仅作输入；需自行核对）】\n${context}`;
}

/** 纯聚合函数：所有子任务都结算，失败/取消不丢失已产生的成本。 */
export function aggregateParallelResults(results: ParallelTaskResult[]): ParallelAggregate {
  const completed = results.filter((r) => r.ok).length;
  const failed = results.length - completed;
  return {
    results,
    completed,
    failed,
    cancelled: results.filter((r) => r.cancelled === true).length,
    status: completed === results.length ? 'completed' : completed > 0 ? 'partial' : 'failed',
    subagentCost: {
      cost: results.reduce((sum, r) => sum + (Number.isFinite(r.cost) ? (r.cost ?? 0) : 0), 0),
      tokensIn: results.reduce((sum, r) => sum + (Number.isFinite(r.tokensIn) ? (r.tokensIn ?? 0) : 0), 0),
      tokensOut: results.reduce((sum, r) => sum + (Number.isFinite(r.tokensOut) ? (r.tokensOut ?? 0) : 0), 0),
    },
  };
}

/** 共享预算均分（floor、余数归最后一项）：总消耗 ≤ 主任务剩余预算。 */
export function splitBudget(budget: number | undefined, n: number): (number | undefined)[] {
  if (budget === undefined || n <= 0) return Array.from({ length: n }, () => undefined);
  if (Number.isInteger(budget)) {
    const each = Math.floor(budget / n);
    const shares = Array.from({ length: n }, () => each);
    shares[n - 1] = each + (budget - each * n);
    return shares;
  }
  return reserveBudget(budget, n).shares;
}
