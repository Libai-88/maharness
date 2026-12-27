/** 工作台依赖维护：任务删除/归档/取消后清理其它任务的前置引用并推进依赖方版本。 */
import type { Task } from '../../plugins/workbench/model';
import { pruneRemovedDependencies } from '../../plugins/workbench/dependencies';
import { convergeDependencies } from './dependency';

export type TaskSnapshots = Map<string, { revision: number; blockedBy: string }>;

const signature = (task: Task): string => JSON.stringify(task.blockedBy ?? []);

export function snapshotTasks(tasks: Task[]): TaskSnapshots {
  return new Map(
    tasks.map((task) => [task.id, { revision: Number((task as Task & { revision?: number }).revision) || 1, blockedBy: signature(task) }]),
  );
}

function applyCleanup(tasks: Task[], snapshots: TaskSnapshots, now: number, skipId?: string): void {
  for (const task of tasks) {
    if (task.id === skipId) continue;
    const previous = snapshots.get(task.id);
    if (!previous || previous.blockedBy === signature(task)) continue;
    const target = task as Task & { revision?: number };
    task.updatedAt = Math.max(now, Number(task.updatedAt) + 1);
    target.revision = skipId ? (Number(target.revision) || 1) + 1 : Math.max(Number(target.revision) || 1, previous.revision + 1);
  }
}

/** saveWorkspace 收尾：清理所有归档/取消任务的前置引用，并按旧快照推进依赖方版本。 */
export function cleanupSavedTasks(tasks: Task[], snapshots: TaskSnapshots, now: number): void {
  const inactive = tasks.filter((task) => task.lifecycle === 'archived' || task.status === 'cancel').map((task) => task.id);
  if (inactive.length) pruneRemovedDependencies(tasks, inactive, now);
  convergeDependencies(tasks);
  applyCleanup(tasks, snapshots, now);
}

/** items.update 归档/取消单个任务：清理其它任务对它的引用并推进依赖方版本。 */
export function cleanupArchivedItem(tasks: Task[], removedId: string, snapshots: TaskSnapshots, now: number): void {
  pruneRemovedDependencies(tasks, [removedId], now);
  applyCleanup(tasks, snapshots, now, removedId);
}
