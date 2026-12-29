/** 个人事项任务依赖校验：字段格式、存在性、环与阻塞完成保护。 */
import type { Note, Project, Task, WorkbenchState } from '../../plugins/workbench/model';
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

function plainMap(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function objectList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function convergeTasks(value: unknown): Task[] {
  return objectList(value).map((raw) => {
    const task = raw as unknown as Task;
    task.blockedBy = stringList(task.blockedBy);
    task.tags = stringList(task.tags);
    task.subs = Array.isArray(task.subs) ? task.subs.filter((sub) => sub && typeof sub === 'object') : [];
    return task;
  });
}

function convergeNotes(value: unknown): Note[] {
  return objectList(value).map((raw) => {
    const note = raw as unknown as Note;
    note.tags = stringList(note.tags);
    return note;
  });
}

/** 兼容旧版或残缺落库快照：保证顶层集合与数组字段为合法容器，避免下游迭代/unshift 崩溃。 */
export function convergeSnapshot(input: WorkbenchState): WorkbenchState {
  const raw = plainMap(input) as Partial<WorkbenchState>;
  return {
    v: 1,
    tasks: convergeTasks(raw.tasks),
    notes: convergeNotes(raw.notes),
    projects: objectList(raw.projects) as unknown as Project[],
    diary: plainMap(raw.diary) as WorkbenchState['diary'],
    diaryTs: plainMap(raw.diaryTs) as WorkbenchState['diaryTs'],
    tomb: plainMap(raw.tomb) as WorkbenchState['tomb'],
    bin: (objectList(raw.bin) as unknown as WorkbenchState['bin']).filter((entry) => entry.rec && typeof entry.rec === 'object'),
    meta: plainMap(raw.meta) as WorkbenchState['meta'],
  };
}

export const convergeDependencies = normalizeDependencies;
