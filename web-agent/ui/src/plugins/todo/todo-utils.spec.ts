import { describe, expect, it } from 'vitest';
import type { Attempt, Row } from './types';
import {
  activeAttempt,
  dueTone,
  filterCounts,
  filterItems,
  matchesFilter,
  priorityLabel,
  recentResultItems,
  repeatLabel,
  todoStats,
} from './todo-utils';

const item = (over: Partial<Row> = {}) =>
  ({
    id: 'item-1',
    title: '事项',
    note: '',
    due: '',
    dueTime: '',
    timeZone: 'Asia/Shanghai',
    prio: 3,
    pid: '',
    repeat: '',
    status: 'todo',
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    lifecycle: 'todo',
    materials: [],
    attempts: [],
    ...over,
  }) as Row;

const run = (status: NonNullable<Attempt['run']>['status'], updatedAt = 0) =>
  ({ id: `run-${status}-${updatedAt}`, status, updatedAt }) as NonNullable<Attempt['run']>;

const NOW = new Date('2026-12-18T04:00:00Z');

describe('todo-utils', () => {
  const overdue = item({ id: 'overdue', title: '逾期待办', due: '2026-12-10' });
  const today = item({ id: 'today', title: '今日待办', due: '2026-12-18' });
  const future = item({ id: 'future', title: '未来待办', due: '2026-12-25' });
  const undated = item({ id: 'undated', title: '未排期待办' });
  const review = item({ id: 'review', title: '待确认', due: '2026-12-18', lifecycle: 'review' });
  const done = item({ id: 'done', title: '已完成', due: '2026-12-10', lifecycle: 'done' });
  const archived = item({ id: 'archived', title: '已归档', due: '2026-12-18', lifecycle: 'archived' });
  const items = [overdue, today, future, undated, review, done, archived];

  it('按事项自身时区判定今日与未来，筛选规则与旧逻辑一致', () => {
    expect(matchesFilter(overdue, 'open', NOW)).toBe(true);
    expect(matchesFilter(done, 'open', NOW)).toBe(false);
    expect(matchesFilter(archived, 'open', NOW)).toBe(false);
    expect(matchesFilter(overdue, 'today', NOW)).toBe(true);
    expect(matchesFilter(today, 'today', NOW)).toBe(true);
    expect(matchesFilter(review, 'today', NOW)).toBe(true);
    expect(matchesFilter(future, 'today', NOW)).toBe(false);
    expect(matchesFilter(done, 'today', NOW)).toBe(false);
    expect(matchesFilter(archived, 'today', NOW)).toBe(false);
    expect(matchesFilter(future, 'next', NOW)).toBe(true);
    expect(matchesFilter(review, 'next', NOW)).toBe(false);
    expect(matchesFilter(undated, 'next', NOW)).toBe(false);
    expect(filterItems(items, 'all', NOW)).toHaveLength(7);

    // 同一时刻在洛杉矶仍是 12 月 17 日
    const la = item({ timeZone: 'America/Los_Angeles', due: '2026-12-17' });
    const laFuture = item({ timeZone: 'America/Los_Angeles', due: '2026-12-18' });
    expect(matchesFilter(la, 'today', NOW)).toBe(true);
    expect(matchesFilter(laFuture, 'today', NOW)).toBe(false);
    expect(matchesFilter(laFuture, 'next', NOW)).toBe(true);
    expect(matchesFilter(item({ due: '2026-12-17' }), 'today', NOW)).toBe(true);
    expect(dueTone(item({ due: '2026-12-17' }), NOW)).toBe('overdue');
  });

  it('六个筛选计数均由同一规则派生', () => {
    expect(filterCounts(items, NOW)).toEqual({ open: 5, today: 3, next: 1, all: 7, done: 1, archived: 1 });
    expect(filterItems(items, 'open', NOW).map((entry) => entry.id)).toEqual(['overdue', 'today', 'future', 'undated', 'review']);
    expect(filterItems(items, 'today', NOW).map((entry) => entry.id)).toEqual(['overdue', 'today', 'review']);
    expect(filterItems(items, 'next', NOW).map((entry) => entry.id)).toEqual(['future']);
    expect(filterItems(items, 'done', NOW).map((entry) => entry.id)).toEqual(['done']);
    expect(filterItems(items, 'archived', NOW).map((entry) => entry.id)).toEqual(['archived']);
  });

  it('到期状态区分未排期、逾期、今天、未来与已关闭', () => {
    expect(dueTone(undated, NOW)).toBe('none');
    expect(dueTone(overdue, NOW)).toBe('overdue');
    expect(dueTone(today, NOW)).toBe('today');
    expect(dueTone(future, NOW)).toBe('upcoming');
    expect(dueTone(done, NOW)).toBe('settled');
    expect(dueTone(archived, NOW)).toBe('settled');
  });

  it('活动运行只识别进行中的运行状态', () => {
    const running = item({ attempts: [{ runId: 'r1', itemRevision: 1, run: run('running') }] });
    const queued = item({ attempts: [{ runId: 'r2', itemRevision: 1, run: run('queued') }] });
    const waiting = item({ attempts: [{ runId: 'r3', itemRevision: 1, run: run('waiting_approval') }] });
    const stopping = item({ attempts: [{ runId: 'r4', itemRevision: 1, run: run('stopping') }] });
    const completed = item({ attempts: [{ runId: 'r5', itemRevision: 1, run: run('completed') }] });
    expect(activeAttempt(running)?.runId).toBe('r1');
    expect(activeAttempt(queued)?.runId).toBe('r2');
    expect(activeAttempt(waiting)?.runId).toBe('r3');
    expect(activeAttempt(stopping)?.runId).toBe('r4');
    expect(activeAttempt(completed)).toBeUndefined();
    expect(activeAttempt(item())).toBeUndefined();
  });

  it('最近结果包含待确认与执行完成，按时间降序截断 8 条', () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      item({
        id: `result-${index}`,
        lifecycle: 'review',
        updatedAt: index,
        attempts: [{ runId: `run-${index}`, itemRevision: 1, run: run('completed', index * 10) }],
      }),
    );
    const noRun = item({ id: 'review-no-run', lifecycle: 'review', updatedAt: 100 });
    const failed = item({
      id: 'failed',
      lifecycle: 'todo',
      updatedAt: 999,
      attempts: [{ runId: 'run-failed', itemRevision: 1, run: run('failed', 999) }],
    });
    const recent = recentResultItems([...rows, noRun, failed]);
    expect(recent).toHaveLength(8);
    expect(recent[0].id).toBe('review-no-run');
    expect(recent[1].id).toBe('result-8');
    expect(recent[7].id).toBe('result-2');
    expect(recent.some((entry) => entry.id === 'failed')).toBe(false);
  });

  it('读数三格在普通模式与速览模式使用真实派生数字', () => {
    const activeItem = item({
      id: 'active',
      title: '执行中',
      updatedAt: 50,
      attempts: [{ runId: 'run-active', itemRevision: 1, run: run('running', 50) }],
    });
    const completed = item({
      id: 'completed',
      lifecycle: 'done',
      updatedAt: 60,
      attempts: [{ runId: 'run-completed', itemRevision: 1, run: run('completed', 60) }],
    });
    const all = [...items, activeItem, completed];
    const counts = filterCounts(all, NOW);
    expect(todoStats(false, all, counts)).toEqual([
      { label: '未完成', value: 6 },
      { label: '今日', value: 3 },
      { label: '待确认', value: 1 },
    ]);
    expect(todoStats(true, all, counts)).toEqual([
      { label: '今日', value: 3 },
      { label: '执行中', value: 1 },
      { label: '最近结果', value: 2 },
    ]);
  });

  it('优先级与重复标签提供中文映射并兼容未知值', () => {
    expect(priorityLabel(1)).toBe('紧急');
    expect(priorityLabel(2)).toBe('高');
    expect(priorityLabel(3)).toBe('中');
    expect(priorityLabel(4)).toBe('低');
    expect(priorityLabel(9)).toBe('9');
    expect(repeatLabel('daily')).toBe('每天');
    expect(repeatLabel('weekdays')).toBe('工作日');
    expect(repeatLabel('weekly')).toBe('每周');
    expect(repeatLabel('monthly')).toBe('每月');
    expect(repeatLabel('yearly')).toBe('yearly');
    expect(repeatLabel('')).toBe('');
  });
});
