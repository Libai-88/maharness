import { describe, expect, it } from 'vitest';
import { blank, taskDefaults, type Project, type Task } from '../../../../plugins/workbench/model';
import {
  focusSummary,
  matchesTaskFilter,
  projectProgress,
  reviewRange,
  reviewSummary,
  sidebarCounts,
  TASK_FILTERS,
  taskFilterCounts,
} from './workbench-utils';

const today = '2026-12-18';

function task(patch: Partial<Task>): Task {
  return taskDefaults({ title: '示例任务', ...patch });
}

describe('工作台纯函数', () => {
  it('筛选计数与任务列表口径一致', () => {
    const tasks = [
      task({ id: 'a', due: today }),
      task({ id: 'b', due: '2026-12-10' }),
      task({ id: 'c', due: '2026-12-25' }),
      task({ id: 'd', due: '', status: 'todo' }),
      task({ id: 'e', due: today, done: true, doneAt: Date.parse('2026-12-18T09:00:00') }),
      task({ id: 'f', due: '2026-12-26', start: '2026-12-18' }),
      task({ id: 'g', due: '2026-12-10', status: 'cancel' }),
    ];
    const counts = taskFilterCounts(tasks, today);
    expect(counts).toEqual({ today: 5, overdue: 1, upcoming: 2, all: 7, done: 1 });
    for (const filter of TASK_FILTERS) {
      expect(tasks.filter((item) => matchesTaskFilter(item, filter, today)).length).toBe(counts[filter]);
    }
  });

  it('今日聚焦读数来自真实数据', () => {
    const data = blank();
    data.projects = [
      { id: 'p1', name: 'A', stage: '', next: '', blocker: '等待接口', status: 'blocked', updatedAt: 1 },
      { id: 'p2', name: 'B', stage: '', next: '', blocker: '', status: 'active', updatedAt: 1 },
    ];
    data.tasks = [
      task({ id: 'a', due: today, est: 3, pomo: 1 }),
      task({ id: 'b', due: '2026-12-12', est: 2 }),
      task({ id: 'c', due: today, done: true, doneAt: Date.parse('2026-12-18T08:00:00') }),
    ];
    data.meta.pomoLog[today] = 2;
    expect(focusSummary(data, today)).toEqual({
      remaining: 2,
      overdue: 1,
      done: 1,
      pomosToday: 2,
      estimatedPomos: 4,
      blockedProjects: 1,
    });
  });

  it('侧栏计数只取真实未完成、受阻与回收站数量', () => {
    const tasks = [task({ id: 'a' }), task({ id: 'b', done: true, doneAt: 1 }), task({ id: 'c', status: 'cancel' })];
    const projects: Project[] = [
      { id: 'p1', name: 'A', stage: '', next: '', blocker: '', status: 'blocked', updatedAt: 1 },
      { id: 'p2', name: 'B', stage: '', next: '', blocker: '', status: 'done', updatedAt: 1 },
    ];
    expect(sidebarCounts(tasks, projects, [{ id: 'x', kind: 'task', rec: tasks[0], idx: 0, at: 1 }])).toEqual({
      tasks: 1,
      projects: 1,
      bin: 1,
    });
  });

  it('项目进度按关联任务计算完成比例', () => {
    const tasks = [task({ id: 'a', pid: 'p1', done: true, doneAt: 1 }), task({ id: 'b', pid: 'p1' }), task({ id: 'c', pid: 'p2' })];
    expect(projectProgress(tasks, 'p1')).toEqual({ done: 1, total: 2, percent: 50 });
    expect(projectProgress(tasks, 'none')).toEqual({ done: 0, total: 0, percent: 0 });
  });

  it('复盘周期按周一起算，月周期覆盖整月', () => {
    const now = new Date(2026, 11, 18, 12);
    expect(reviewRange('week', 0, now)).toEqual({ start: '2026-12-14', end: '2026-12-20' });
    expect(reviewRange('week', -1, now)).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(reviewRange('month', 0, now)).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('复盘汇总只统计周期内记录并生成逐日点', () => {
    const data = blank();
    data.projects = [{ id: 'p1', name: 'A', stage: '', next: '', blocker: '', status: 'blocked', updatedAt: 1 }];
    data.tasks = [
      task({
        id: 'a',
        pid: 'p1',
        done: true,
        doneAt: new Date(2026, 11, 15, 10).getTime(),
        pomo: 2,
        createdAt: new Date(2026, 11, 14, 9).getTime(),
      }),
      task({ id: 'b', pid: 'p1', createdAt: new Date(2026, 11, 16, 9).getTime() }),
      task({ id: 'c', done: true, doneAt: new Date(2026, 10, 30, 10).getTime(), createdAt: new Date(2026, 10, 29, 9).getTime() }),
    ];
    data.meta.pomoLog['2026-12-15'] = 3;
    data.meta.pomoLog['2026-11-30'] = 4;
    const summary = reviewSummary(data, 'week', 0, new Date(2026, 11, 18, 12));
    expect(summary.start).toBe('2026-12-14');
    expect(summary.done.map((item) => item.id)).toEqual(['a']);
    expect(summary.created.map((item) => item.id)).toEqual(['a', 'b']);
    expect(summary.pomo).toBe(3);
    expect(summary.blocked).toBe(1);
    expect(summary.points).toHaveLength(7);
    expect(summary.points.find((point) => point.date === '12-15')).toEqual({ date: '12-15', done: 1, pomo: 3 });
  });
});
