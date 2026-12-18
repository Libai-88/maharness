import { day, live, shift, todayTask, type Project, type Task, type WorkbenchState } from '../../../../plugins/workbench/model';

export type TaskFilter = 'today' | 'overdue' | 'upcoming' | 'all' | 'done';
export const TASK_FILTERS: TaskFilter[] = ['today', 'overdue', 'upcoming', 'all', 'done'];

export interface TaskFilterCounts {
  today: number;
  overdue: number;
  upcoming: number;
  all: number;
  done: number;
}

/** 与任务列表筛选完全一致的纯函数判定，筛选页签计数复用它避免口径漂移。 */
export function matchesTaskFilter(task: Task, filter: TaskFilter, today = day()) {
  if (filter === 'today') return todayTask(task, today);
  if (filter === 'overdue') return live(task) && !!task.due && task.due < today;
  if (filter === 'upcoming') return live(task) && (!task.due || (task.due > today && !(task.start && task.start <= today)));
  if (filter === 'done') return task.done;
  return true;
}

export function taskFilterCounts(tasks: Task[], today = day()): TaskFilterCounts {
  const counts: TaskFilterCounts = { today: 0, overdue: 0, upcoming: 0, all: tasks.length, done: 0 };
  for (const task of tasks) {
    if (matchesTaskFilter(task, 'today', today)) counts.today += 1;
    if (matchesTaskFilter(task, 'overdue', today)) counts.overdue += 1;
    if (matchesTaskFilter(task, 'upcoming', today)) counts.upcoming += 1;
    if (task.done) counts.done += 1;
  }
  return counts;
}

export interface FocusSummary {
  remaining: number;
  overdue: number;
  done: number;
  pomosToday: number;
  estimatedPomos: number;
  blockedProjects: number;
}

/** 今日聚焦页与读数轨的真实数字，全部由当前状态推导。 */
export function focusSummary(data: WorkbenchState, today = day()): FocusSummary {
  const todayList = data.tasks.filter((task) => todayTask(task, today));
  const remaining = todayList.filter(live);
  return {
    remaining: remaining.length,
    overdue: data.tasks.filter((task) => live(task) && !!task.due && task.due < today).length,
    done: todayList.filter((task) => task.done).length,
    pomosToday: data.meta.pomoLog[today] || 0,
    estimatedPomos: remaining.reduce((sum, task) => sum + Math.max(0, task.est - task.pomo), 0),
    blockedProjects: data.projects.filter((project) => project.status === 'blocked').length,
  };
}

export function sidebarCounts(tasks: Task[], projects: Project[], bin: WorkbenchState['bin']) {
  return {
    tasks: tasks.filter(live).length,
    projects: projects.filter((project) => project.status === 'blocked').length,
    bin: bin.length,
  };
}

export function projectProgress(tasks: Task[], projectId: string) {
  const linked = tasks.filter((task) => task.pid === projectId);
  const done = linked.filter((task) => task.done).length;
  return { done, total: linked.length, percent: linked.length ? (done / linked.length) * 100 : 0 };
}

export function reviewRange(range: string, offset: number, now = new Date()) {
  if (range === 'month') {
    return {
      start: day(new Date(now.getFullYear(), now.getMonth() + offset, 1)),
      end: day(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)),
    };
  }
  const start = shift(day(now), -((now.getDay() + 6) % 7) + offset * 7);
  return { start, end: shift(start, 6) };
}

export interface ReviewSummary {
  start: string;
  end: string;
  done: Task[];
  created: Task[];
  blocked: number;
  pomo: number;
  points: { date: string; done: number; pomo: number }[];
}

export function reviewSummary(data: WorkbenchState, range: string, offset: number, now = new Date()): ReviewSummary {
  const { start, end } = reviewRange(range, offset, now);
  const inside = (stamp: number) => day(new Date(stamp)) >= start && day(new Date(stamp)) <= end;
  const done = data.tasks.filter((task) => task.done && !!task.doneAt && inside(task.doneAt));
  const created = data.tasks.filter((task) => inside(task.createdAt));
  const pomo = Object.entries(data.meta.pomoLog)
    .filter(([date]) => date >= start && date <= end)
    .reduce((sum, [, count]) => sum + Number(count), 0);
  const points: ReviewSummary['points'] = [];
  for (let date = start; date <= end; date = shift(date, 1))
    points.push({
      date: date.slice(5),
      done: done.filter((task) => day(new Date(task.doneAt ?? 0)) === date).length,
      pomo: Number(data.meta.pomoLog[date]) || 0,
    });
  return {
    start,
    end,
    done,
    created,
    blocked: data.projects.filter((project) => project.status === 'blocked').length,
    pomo,
    points,
  };
}
