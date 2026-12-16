import type { WorkbenchItem, WorkbenchSummary } from './workbench-api';

export type TodoGroupKey = 'overdue' | 'today' | 'upcoming' | 'unscheduled';

export interface TodoSection {
  key: TodoGroupKey;
  title: string;
  hint: string;
  items: WorkbenchItem[];
}

export interface FocusCandidate {
  group: TodoGroupKey;
  groupLabel: string;
  item: WorkbenchItem;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const MONTHS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const GROUP_LABELS: Record<TodoGroupKey, string> = {
  overdue: '逾期',
  today: '今天',
  upcoming: '即将到来',
  unscheduled: '未排期',
};

export function formatWorkbenchDate(today: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (!match) return { day: today || '--', monthLabel: '今日', weekday: '', year: '' };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return {
    day: String(day),
    monthLabel: `${MONTHS[month - 1] ?? month}月`,
    weekday: WEEKDAYS[date.getDay()] ?? '',
    year: String(year),
  };
}

export function summarizeToday(summary: Pick<WorkbenchSummary, 'overdue' | 'todayItems' | 'upcoming' | 'unscheduled'>): string {
  const parts: string[] = [];
  if (summary.overdue.length) parts.push(`逾期 ${summary.overdue.length} 件`);
  if (summary.todayItems.length) parts.push(`今天 ${summary.todayItems.length} 件`);
  if (summary.upcoming.length) parts.push(`后面排了 ${summary.upcoming.length} 件`);
  if (summary.unscheduled.length) parts.push(`另有 ${summary.unscheduled.length} 件未排期`);
  return parts.length ? `${parts.join('，')}。` : '今天没有排期，桌面很干净。';
}

export function todoSections(summary: Pick<WorkbenchSummary, 'overdue' | 'todayItems' | 'upcoming' | 'unscheduled'>): TodoSection[] {
  const sections: TodoSection[] = [
    { key: 'overdue', title: '逾期', hint: '先处理这几件，别让它们滚雪球', items: summary.overdue },
    { key: 'today', title: '今天', hint: '今天要完成的事', items: summary.todayItems },
    { key: 'upcoming', title: '即将到来', hint: '排在后面，心里有数', items: summary.upcoming },
    { key: 'unscheduled', title: '未排期', hint: '还没定时间，可以稍后再安排', items: summary.unscheduled },
  ];
  return sections.filter((section) => section.items.length > 0);
}

export function focusCandidates(summary: Pick<WorkbenchSummary, 'overdue' | 'todayItems' | 'upcoming' | 'unscheduled'>): FocusCandidate[] {
  return todoSections(summary).flatMap((section) =>
    section.items.map((item) => ({ group: section.key, groupLabel: GROUP_LABELS[section.key], item })),
  );
}

export function formatItemMeta(item: Pick<WorkbenchItem, 'due' | 'dueTime' | 'note'>): string {
  const due = item.due ? `${item.due}${item.dueTime ? ` ${item.dueTime}` : ''}` : '未排期';
  return item.note ? `${due} · ${item.note}` : due;
}

export function relativeRunTime(timestamp: number, now = Date.now()): string {
  if (!Number.isFinite(timestamp)) return '';
  const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 172_800_000) return '昨天';
  const date = new Date(ms);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function shortArtifactName(label: string): string {
  const parts = label.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : label;
}

export function nextDueLabel(timestamp?: number): string | null {
  if (!timestamp || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
  return `下次 ${date.getMonth() + 1}月${date.getDate()}日`;
}

export function automationHint(item: { prompt?: string; nextDueAt?: number }): string {
  const next = nextDueLabel(item.nextDueAt);
  const prompt = item.prompt?.trim();
  return [next, prompt].filter(Boolean).join(' · ') || '触发条件待补充';
}
