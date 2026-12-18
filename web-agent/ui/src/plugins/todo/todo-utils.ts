import type { Attempt, Row } from './types';

export const FILTERS = [
  ['open', '未完成'],
  ['today', '今日'],
  ['next', '接下来'],
  ['all', '全部'],
  ['done', '已完成'],
  ['archived', '已归档'],
] as const;

export type TodoFilter = (typeof FILTERS)[number][0];

const PRIORITY_LABELS: Record<number, string> = { 1: '紧急', 2: '高', 3: '中', 4: '低' };
const REPEAT_LABELS: Record<string, string> = { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' };
type DueTone = 'none' | 'settled' | 'overdue' | 'today' | 'upcoming';

function dateFor(item: Pick<Row, 'timeZone'>, now: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: item.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function isClosed(item: Pick<Row, 'lifecycle'>) {
  return item.lifecycle === 'done' || item.lifecycle === 'archived';
}

function isTodayItem(item: Row, now: Date) {
  return !!item.due && item.due <= dateFor(item, now) && !isClosed(item);
}

export function matchesFilter(item: Row, filter: TodoFilter, now = new Date()) {
  if (filter === 'open') return !isClosed(item);
  if (filter === 'today') return isTodayItem(item, now);
  if (filter === 'next') return item.lifecycle === 'todo' && item.due > dateFor(item, now);
  if (filter === 'all') return true;
  return item.lifecycle === filter;
}

export function filterItems(items: Row[], filter: TodoFilter, now = new Date()) {
  return items.filter((item) => matchesFilter(item, filter, now));
}

export function filterCounts(items: Row[], now = new Date()): Record<TodoFilter, number> {
  const counts: Record<TodoFilter, number> = { open: 0, today: 0, next: 0, all: 0, done: 0, archived: 0 };
  for (const item of items) {
    for (const [filter] of FILTERS) {
      if (matchesFilter(item, filter, now)) counts[filter] += 1;
    }
  }
  return counts;
}

export function dueTone(item: Row, now = new Date()): DueTone {
  if (!item.due) return 'none';
  if (isClosed(item)) return 'settled';
  const today = dateFor(item, now);
  if (item.due < today) return 'overdue';
  if (item.due === today) return 'today';
  return 'upcoming';
}

export function activeAttempt(item: Row): Attempt | undefined {
  return item.attempts.find((attempt) => attempt.run && ['queued', 'running', 'waiting_approval', 'stopping'].includes(attempt.run.status));
}

export function recentResultItems(items: Row[]) {
  return items
    .filter((item) => item.lifecycle === 'review' || item.attempts.some((attempt) => attempt.run?.status === 'completed'))
    .sort((a, b) => (b.attempts[0]?.run?.updatedAt ?? b.updatedAt) - (a.attempts[0]?.run?.updatedAt ?? a.updatedAt))
    .slice(0, 8);
}

export function todoStats(overview: boolean, items: Row[], counts: Record<TodoFilter, number>) {
  if (overview) {
    return [
      { label: '今日', value: counts.today },
      { label: '执行中', value: items.filter((item) => activeAttempt(item)).length },
      { label: '最近结果', value: recentResultItems(items).length },
    ];
  }
  return [
    { label: '未完成', value: counts.open },
    { label: '今日', value: counts.today },
    { label: '待确认', value: items.filter((item) => item.lifecycle === 'review').length },
  ];
}

export function priorityLabel(prio: number) {
  return PRIORITY_LABELS[prio] ?? String(prio);
}

export function repeatLabel(repeat: string) {
  return repeat ? (REPEAT_LABELS[repeat] ?? repeat) : '';
}
