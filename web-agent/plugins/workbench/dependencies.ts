/** 工作台任务依赖：阻塞判定、环检测、导入/合并收敛与展示辅助。 */
import type { Task } from './model';

const isLive = (task: Task) => !task.done && task.status !== 'cancel';

export const blockedByValue = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id.trim()).map((id) => id.trim()))].slice(0, 8)
    : [];

export function dependsOnAny(byId: Map<string, Task>, startIds: string[], targetId: string): boolean {
  const stack = Array.isArray(startIds) ? [...startIds] : [];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop() as string;
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const task = byId.get(id);
    if (task) stack.push(...blockedByValue(task.blockedBy));
  }
  return false;
}

export function hasDependencyCycle(tasks: Task[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) if (dependsOnAny(byId, blockedByValue(task.blockedBy), task.id)) return true;
  return false;
}

/** 清理悬空/自引用/超限/环依赖；对导入或合并数据做确定性收敛，避免阻塞关系污染工作台。 */
export function normalizeDependencies(tasks: Task[]): void {
  const ids = new Set(tasks.map((task) => task.id));
  // 归档/取消任务已不在活跃视图，不应继续作为其它任务的前置引用；导入与合并时一并清理。
  const inactive = new Set(
    tasks
      .filter((task) => task.status === 'cancel' || (task as Task & { lifecycle?: string }).lifecycle === 'archived')
      .map((task) => task.id),
  );
  for (const task of tasks) {
    task.blockedBy = [...new Set(blockedByValue(task.blockedBy))]
      .filter((id) => ids.has(id) && id !== task.id && !inactive.has(id))
      .slice(0, 8);
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    task.blockedBy = task.blockedBy.filter((blockerId) => !dependsOnAny(byId, [blockerId], task.id));
  }
}

/** 仍未完成的前置任务；已完成或已取消的前置不会阻塞。 */
export function liveBlockers(task: Task, tasks: Task[]): Task[] {
  const byId = new Map(tasks.map((item) => [item.id, item]));
  return blockedByValue(task.blockedBy)
    .map((id) => byId.get(id))
    .filter((blocker): blocker is Task => !!blocker && isLive(blocker));
}

export function canCompleteTask(task: Task, tasks: Task[]): boolean {
  return task.done || liveBlockers(task, tasks).length === 0;
}

/** 将 blockerId 设为 taskId 的前置是否会形成环。 */
export function wouldCreateDependencyCycle(tasks: Task[], taskId: string, blockerId: string): boolean {
  if (taskId === blockerId) return true;
  return dependsOnAny(new Map(tasks.map((task) => [task.id, task])), [blockerId], taskId);
}

export function pruneRemovedDependencies(tasks: Task[], ids: string[], now: number): void {
  for (const task of tasks) {
    const list = blockedByValue(task.blockedBy);
    if (!Array.isArray(task.blockedBy)) task.blockedBy = list;
    if (list.some((blockerId) => ids.includes(blockerId))) {
      task.blockedBy = list.filter((blockerId) => !ids.includes(blockerId));
      task.updatedAt = now;
    }
  }
}

export function blockerSuffix(task: Task, tasks: Task[], prefix: string): string {
  const names = liveBlockers(task, tasks).map((blocker) => blocker.title);
  return names.length ? ` · ${prefix}: ${names.join(' / ')}` : '';
}

export function countBlockedSelected(tasks: Task[], ids: string[]): number {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return ids.filter((id) => {
    const task = byId.get(id);
    return !!task && !task.done && liveBlockers(task, tasks).length > 0;
  }).length;
}
