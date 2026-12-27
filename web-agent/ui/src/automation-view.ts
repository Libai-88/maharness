import type { Automation, AutomationOccurrence, AutomationTrigger } from './automation-api';

export const STATE_LABELS: Record<string, string> = {
  draft: '待确认',
  active: '已启用',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败',
  running: '运行中',
  queued: '排队中',
  retrying: '等待重试',
  skipped: '已跳过',
};

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const RECURRENCE_LABELS = { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' } as const;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatTime(timestamp: number, now = Date.now()): string {
  if (!Number.isFinite(timestamp)) return '未安排';
  const date = new Date(timestamp);
  const nowDate = new Date(now);
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((start(date) - start(nowDate)) / 86_400_000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (dayDiff === 0) return `今天 ${time}`;
  if (dayDiff === 1) return `明天 ${time}`;
  if (dayDiff === -1) return `昨天 ${time}`;
  const year = date.getFullYear() === nowDate.getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

function formatDateTime(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '未安排';
  const date = new Date(timestamp);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function recurrenceLabel(trigger: Extract<AutomationTrigger, { type: 'schedule' }>): string {
  if (trigger.recurrence === 'weekly') return `每${WEEKDAYS[trigger.dayOfWeek ?? 1] ?? '周一'}`;
  if (trigger.recurrence === 'monthly') return `每月 ${trigger.dayOfMonth ?? 1} 日`;
  return RECURRENCE_LABELS[trigger.recurrence];
}

export function triggerSummary(trigger: AutomationTrigger): string {
  if (trigger.type === 'manual') return '手动运行';
  if (trigger.type === 'once') return `单次 · ${formatDateTime(trigger.at)}`;
  if (trigger.type === 'schedule') return `${recurrenceLabel(trigger)} ${trigger.time || '--:--'} · ${trigger.timeZone || '未设时区'}`;
  if (trigger.type === 'file') return `文件变化 · ${trigger.path || '未填写路径'}`;
  return `网址变化 · ${trigger.url || '未填写网址'}`;
}

function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

function shortHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function triggerTimeBlock(trigger: AutomationTrigger): { badge: string; primary: string; secondary: string; title: string } {
  const title = triggerSummary(trigger);
  if (trigger.type === 'manual') return { badge: '手动', primary: '随时', secondary: '手动触发', title };
  if (trigger.type === 'schedule') return { badge: '周期', primary: trigger.time || '--:--', secondary: recurrenceLabel(trigger), title };
  if (trigger.type === 'once') {
    const date = new Date(trigger.at);
    if (!Number.isFinite(date.getTime())) return { badge: '单次', primary: '待定', secondary: '单次', title };
    return {
      badge: '单次',
      primary: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
      secondary: `${date.getMonth() + 1}月${date.getDate()}日`,
      title,
    };
  }
  if (trigger.type === 'file') return { badge: '文件', primary: '监听', secondary: shortPath(trigger.path) || '未填路径', title };
  return { badge: '网址', primary: '监听', secondary: shortHost(trigger.url) || '未填网址', title };
}

export function automationStateView(item: Pick<Automation, 'state' | 'approval'>): {
  label: string;
  tone: 'pending' | 'active' | 'paused' | 'danger' | 'muted';
  detail: string;
} {
  if (item.approval === 'pending') return { label: '待确认', tone: 'pending', detail: '确认后才会按计划开工' };
  if (item.state === 'active') return { label: '已启用', tone: 'active', detail: '按计划值守中' };
  if (item.state === 'paused') return { label: '已暂停', tone: 'paused', detail: '已暂停，恢复后继续排期' };
  if (item.state === 'failed') return { label: '失败', tone: 'danger', detail: '上次执行失败，请检查记录' };
  return { label: STATE_LABELS[item.state] ?? item.state, tone: 'muted', detail: '' };
}

export function automationCounts(automations: Automation[]): { active: number; pending: number; paused: number; total: number } {
  let active = 0;
  let pending = 0;
  let paused = 0;
  for (const item of automations) {
    if (item.approval === 'pending') pending += 1;
    else if (item.state === 'active') active += 1;
    else if (item.state === 'paused') paused += 1;
  }
  return { active, pending, paused, total: automations.length };
}

export function orderAutomations(automations: Automation[]): Automation[] {
  const rank = (item: Automation) => {
    if (item.approval === 'pending') return 0;
    if (item.state === 'active') return 1;
    if (item.state === 'paused') return 2;
    return 3;
  };
  return [...automations].sort((left, right) => {
    const rankDiff = rank(left) - rank(right);
    if (rankDiff !== 0) return rankDiff;
    if (rank(left) === 1) return (left.nextDueAt ?? Number.POSITIVE_INFINITY) - (right.nextDueAt ?? Number.POSITIVE_INFINITY);
    return 0;
  });
}

export function nextActiveAutomation(automations: Automation[]): Automation | null {
  const candidates = automations
    .filter((item) => item.approval !== 'pending' && item.state === 'active' && Number.isFinite(item.nextDueAt))
    .sort((left, right) => (left.nextDueAt ?? 0) - (right.nextDueAt ?? 0));
  return candidates[0] ?? null;
}

export function nextRunHint(item: Pick<Automation, 'state' | 'approval' | 'nextDueAt'>, now = Date.now()): string {
  if (item.approval === 'pending') return '确认后才会按计划开工';
  if (item.state === 'paused') return '已暂停，恢复后继续排期';
  if (Number.isFinite(item.nextDueAt)) return `下次：${formatTime(item.nextDueAt ?? 0, now)}`;
  if (item.state === 'active') return '未安排下次运行';
  return '未安排下次运行';
}

export function groupOccurrences(occurrences: AutomationOccurrence[]): Map<string, AutomationOccurrence[]> {
  const grouped = new Map<string, AutomationOccurrence[]>();
  for (const occurrence of occurrences) {
    const list = grouped.get(occurrence.automationId) ?? [];
    list.push(occurrence);
    grouped.set(occurrence.automationId, list);
  }
  return grouped;
}

export function occurrenceView(occurrence: AutomationOccurrence): {
  outcome: string;
  tone: 'success' | 'danger' | 'active' | 'muted';
  running: boolean;
} {
  const tone =
    occurrence.state === 'failed'
      ? 'danger'
      : occurrence.state === 'running' || occurrence.state === 'queued' || occurrence.state === 'retrying'
        ? 'active'
        : occurrence.state === 'completed'
          ? 'success'
          : 'muted';
  const outcome = occurrence.runMissing
    ? '运行记录已删除'
    : occurrence.state === 'queued'
      ? occurrence.reason
        ? `排队等前一次运行结束后开始（${occurrence.reason}）`
        : '排队等待前一次运行结束'
      : occurrence.state === 'retrying'
        ? (occurrence.reason ?? '等待自动重试')
        : (occurrence.run?.error ?? occurrence.reason ?? STATE_LABELS[occurrence.state] ?? occurrence.state);
  const running = Boolean(occurrence.run && ['queued', 'running', 'waiting_approval'].includes(occurrence.run.status));
  return { outcome, tone, running };
}

export function lastRunView(
  history: AutomationOccurrence[],
  now = Date.now(),
): { label: string; error: string | null; tone: 'success' | 'danger' | 'active' | 'muted' } {
  const last = history[0];
  if (!last) return { label: '尚未运行', error: null, tone: 'muted' };
  const label = `上次：${STATE_LABELS[last.state] ?? last.state} · ${formatTime(last.dueAt, now)}`;
  const error = last.runMissing ? '运行记录已删除' : (last.run?.error ?? last.reason ?? null);
  return { label, error, tone: occurrenceView(last).tone };
}
