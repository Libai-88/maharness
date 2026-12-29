/** 个人事项任务依赖校验：字段格式、存在性、环与阻塞完成保护。 */
import type { Task, WorkbenchState } from '../../plugins/workbench/model';
import { hasDependencyCycle, liveBlockers, normalizeDependencies } from '../../plugins/workbench/dependencies';
import type { PersonalItem } from './items';

export function normalizeBlockedByField(item: PersonalItem): boolean {
  const list = item.blockedBy;
  if (
    !Array.isArray(list) ||
    list.length > 8 ||
    list.some((id) => typeof id !== 'string' || !id.trim() || id.length > 200) ||
    new Set(list).size !== list.length
  )
    return false;
  item.blockedBy = list.map((id) => id.trim());
  return true;
}

export function hasUnknownBlocker(item: PersonalItem, state: WorkbenchState): boolean {
  const known = new Set(state.tasks.filter((task) => task.id !== item.id).map((task) => task.id));
  return item.blockedBy.includes(item.id) || item.blockedBy.some((id) => !known.has(id));
}

export function hasDependencyCycleInState(state: WorkbenchState, item: PersonalItem): boolean {
  const tasks = state.tasks.map((task) => (task.id === item.id ? item : task));
  if (!tasks.some((task) => task.id === item.id)) tasks.push(item);
  return hasDependencyCycle(tasks);
}

export function completionIsBlocked(item: PersonalItem, old: PersonalItem, tasks: Task[], id: string): boolean {
  if (!item.done || old.done) return false;
  const candidate = { ...item, done: false, status: item.status === 'cancel' ? 'todo' : item.status };
  const graph = [...tasks.filter((task) => task.id !== id), candidate];
  return liveBlockers(candidate, graph).length > 0;
}

export function hasBlockedCompletion(tasks: Task[], previousTasks: Task[]): boolean {
  return tasks.some((task) => {
    const old = previousTasks.find((item) => item.id === task.id);
    return task.done && !old?.done && liveBlockers(task, tasks).length > 0;
  });
}

/** 兼容 blockedBy 引入前落库的旧任务：snapshot 不经过 normalize，需兜底数组默认值。 */
export function withBlockedByDefaults(data: WorkbenchState): WorkbenchState {
  if (Array.isArray(data.tasks)) for (const task of data.tasks) if (task && !Array.isArray(task.blockedBy)) task.blockedBy = [];
  return data;
}

export const convergeDependencies = normalizeDependencies;
