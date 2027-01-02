import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { AutomationError } from './automation-errors';
import type { AutomationTrigger } from './automations';

const RECURRENCE_ALIASES: Record<string, Extract<AutomationTrigger, { type: 'schedule' }>['recurrence']> = {
  daily: 'daily',
  day: 'daily',
  everyday: 'daily',
  每日: 'daily',
  每天: 'daily',
  weekdays: 'weekdays',
  weekday: 'weekdays',
  工作日: 'weekdays',
  每个工作日: 'weekdays',
  weekly: 'weekly',
  week: 'weekly',
  每周: 'weekly',
  monthly: 'monthly',
  month: 'monthly',
  每月: 'monthly',
};
export const URL_TRIGGER_MAX_BYTES = 2 * 1024 * 1024;

export async function hashBoundedResponseBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > URL_TRIGGER_MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new AutomationError(413, 'URL_TRIGGER_TOO_LARGE', 'URL 响应超过 2 MB');
  }
  if (!response.body) return createHash('sha256').update('').digest('hex');
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > URL_TRIGGER_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AutomationError(413, 'URL_TRIGGER_TOO_LARGE', 'URL 响应超过 2 MB');
      }
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  return hash.digest('hex');
}
const WEEKDAY_ALIASES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  周日: 0,
  星期日: 0,
  星期天: 0,
  mon: 1,
  monday: 1,
  周一: 1,
  星期一: 1,
  tue: 2,
  tuesday: 2,
  周二: 2,
  星期二: 2,
  wed: 3,
  wednesday: 3,
  周三: 3,
  星期三: 3,
  thu: 4,
  thursday: 4,
  周四: 4,
  星期四: 4,
  fri: 5,
  friday: 5,
  周五: 5,
  星期五: 5,
  sat: 6,
  saturday: 6,
  周六: 6,
  星期六: 6,
};

function timestampValue(value: unknown): number {
  if (typeof value === 'string') return Date.parse(value);
  if (typeof value === 'number' && Number.isFinite(value)) return value > 0 && value < 1e12 ? value * 1000 : value;
  return Number.NaN;
}

function weekdayValue(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  const text = String(value).trim().toLowerCase();
  if (/^\d$/.test(text)) return Number(text);
  return WEEKDAY_ALIASES[text];
}

function timeText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  const match = /^(?:(上午|早上|凌晨|中午|下午|晚上)\s*)?(\d{1,2})\s*[:：点时]\s*(\d{1,2})?/.exec(text);
  if (!match) return text;
  let hour = Number(match[2]);
  const period = match[1];
  if ((period === '下午' || period === '晚上' || period === '中午') && hour < 12) hour += 12;
  if ((period === '上午' || period === '早上' || period === '凌晨') && hour === 12) hour = 0;
  const minute = Number(match[3] ?? 0);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function presetCron(cron: unknown): Partial<Record<string, unknown>> {
  const raw = String(cron ?? '').trim();
  // 兼容模型偶发的 6 字段 cron（首字段为秒，且为 0）
  const text = raw.split(/\s+/).length === 6 && /^0\s+/.test(raw) ? raw.replace(/^0\s+/, '') : raw;
  const match = /^(\d{1,2})\s+(\d{1,2})\s+(\*|\d{1,2})\s+\*\s+(\*|\d|1-5|[A-Za-z]{3,9})$/i.exec(text);
  if (!match) return {};
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) return {};
  const result: Record<string, unknown> = {
    recurrence: 'daily',
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
  const dayOfMonth = match[3];
  const dayOfWeek = match[4];
  if (dayOfMonth !== '*') {
    result.recurrence = 'monthly';
    result.dayOfMonth = Number(dayOfMonth);
  } else if (dayOfWeek === '1-5') {
    result.recurrence = 'weekdays';
  } else if (dayOfWeek !== '*') {
    const weekday = weekdayValue(dayOfWeek);
    if (weekday === undefined || weekday < 0 || weekday > 6) return {};
    result.recurrence = 'weekly';
    result.dayOfWeek = weekday;
  }
  return result;
}

const LEGACY_TRIGGER_KEYS = [
  'kind',
  'timezone',
  'repeat',
  'frequency',
  'weekday',
  'monthDay',
  'runAt',
  'scheduledAt',
  'datetime',
  'when',
  'file',
  'filePath',
  'watchPath',
  'href',
  'address',
];

function triggerTypeOf(raw: Record<string, unknown>): string {
  const requested = String(raw.type ?? raw.kind ?? '')
    .trim()
    .toLowerCase();
  if (['recurring', 'cron', 'scheduled', 'timer', 'every', 'recurrence'].includes(requested) && requested !== 'timer') return 'schedule';
  if (['one-time', 'one_time', 'at', 'timer'].includes(requested)) return 'once';
  if (['watch', 'file-watch', 'file_watch'].includes(requested)) return 'file';
  if (['webhook', 'http', 'page'].includes(requested)) return 'url';
  return requested;
}

function fillOnceFields(trigger: Record<string, unknown>, raw: Record<string, unknown>): void {
  trigger.at = raw.at ?? raw.runAt ?? raw.scheduledAt ?? raw.datetime ?? raw.when;
}

function scheduleRecurrence(raw: Record<string, unknown>, recurrence: string, time: string | undefined): unknown {
  if (recurrence) return RECURRENCE_ALIASES[recurrence] ?? raw.recurrence;
  const hasWeekday = raw.dayOfWeek !== undefined || raw.weekday !== undefined;
  const hasMonthDay = raw.dayOfMonth !== undefined || raw.monthDay !== undefined;
  if (hasWeekday) return 'weekly';
  if (hasMonthDay) return 'monthly';
  return time !== undefined ? 'daily' : undefined;
}

function fillScheduleFields(trigger: Record<string, unknown>, raw: Record<string, unknown>): void {
  trigger.timeZone = raw.timeZone ?? raw.timezone;
  const time = timeText(raw.time ?? raw.atTime);
  if (time !== undefined) trigger.time = time;
  const recurrence = String(raw.recurrence ?? raw.repeat ?? raw.frequency ?? '')
    .trim()
    .toLowerCase();
  trigger.recurrence = scheduleRecurrence(raw, recurrence, time);
  trigger.dayOfWeek = weekdayValue(raw.dayOfWeek ?? raw.weekday);
  const dayOfMonth = raw.dayOfMonth ?? raw.monthDay;
  trigger.dayOfMonth = dayOfMonth === undefined ? undefined : Number(dayOfMonth);
  trigger.startAt = raw.startAt === undefined ? undefined : timestampValue(raw.startAt);
  if (raw.cron !== undefined) Object.assign(trigger, presetCron(raw.cron), {});
}

/** Translate common model-supplied shapes into the public preset trigger contract. */
function normalizeTriggerInput(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  const type = triggerTypeOf(raw);
  const trigger: Record<string, unknown> = { ...raw, type };
  if (type === 'once') fillOnceFields(trigger, raw);
  else if (type === 'schedule') fillScheduleFields(trigger, raw);
  else if (type === 'file') trigger.path = raw.path ?? raw.file ?? raw.filePath ?? raw.watchPath;
  else if (type === 'url') trigger.url = raw.url ?? raw.href ?? raw.address;
  for (const key of LEGACY_TRIGGER_KEYS) delete trigger[key];
  return trigger;
}

function parseOnceTrigger(trigger: Record<string, unknown>): AutomationTrigger {
  const rawAt = trigger.at ?? trigger.runAt;
  const at = timestampValue(rawAt);
  if (!Number.isFinite(at) || at <= 0) throw new AutomationError(400, 'INVALID_TRIGGER', '一次性任务需要有效时间');
  return { type: 'once', at: Math.trunc(at) };
}

function parseTimeZone(value: unknown): string {
  const raw = String(value ?? '').trim();
  // 非原生模型经常漏填时区；缺省回退到宿主本地时区，无效值仍明确报错。
  const timeZone = raw || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format();
  } catch {
    throw new AutomationError(400, 'INVALID_TRIGGER', '时区无效');
  }
  return timeZone;
}

function parseDayOfWeek(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 6) {
    throw new AutomationError(400, 'INVALID_TRIGGER', '每周运行日无效');
  }
  return value as number;
}

function parseDayOfMonth(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 31) {
    throw new AutomationError(400, 'INVALID_TRIGGER', '每月运行日无效');
  }
  return value as number;
}

function parseScheduleTrigger(trigger: Record<string, unknown>): AutomationTrigger {
  const recurrence = String(trigger.recurrence);
  if (!['daily', 'weekdays', 'weekly', 'monthly'].includes(recurrence)) {
    throw new AutomationError(400, 'INVALID_TRIGGER', '周期规则无效');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(trigger.time))) throw new AutomationError(400, 'INVALID_TRIGGER', '运行时间须为 HH:mm');
  const timeZone = parseTimeZone(trigger.timeZone ?? trigger.timezone);
  const dayOfWeek = parseDayOfWeek(trigger.dayOfWeek);
  const dayOfMonth = parseDayOfMonth(trigger.dayOfMonth);
  const startAt = trigger.startAt === undefined ? undefined : timestampValue(trigger.startAt);
  return {
    type: 'schedule',
    recurrence: recurrence as 'daily' | 'weekdays' | 'weekly' | 'monthly',
    time: String(trigger.time),
    timeZone,
    ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
    ...(dayOfMonth !== undefined ? { dayOfMonth } : {}),
    ...(startAt !== undefined && Number.isFinite(startAt) ? { startAt } : {}),
  };
}

function parseFileTrigger(trigger: Record<string, unknown>): AutomationTrigger {
  const path = String(trigger.path ?? '')
    .replace(/\\/g, '/')
    .trim();
  const segments = path.split('/').filter((segment) => segment && segment !== '.');
  if (!path || isAbsolute(path) || segments.includes('..')) {
    throw new AutomationError(400, 'INVALID_TRIGGER', '文件触发器只能使用工作区内的相对路径');
  }
  if (['outputs', '.maharness'].includes(segments[0]?.toLowerCase())) {
    throw new AutomationError(400, 'INVALID_TRIGGER', '文件触发器不能指向生成或运行时目录');
  }
  return { type: 'file', path };
}

function parseUrlTrigger(trigger: Record<string, unknown>): AutomationTrigger {
  let url: URL;
  try {
    url = new URL(String(trigger.url));
  } catch {
    throw new AutomationError(400, 'INVALID_TRIGGER', 'URL 无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AutomationError(400, 'INVALID_TRIGGER', 'URL 只支持 http/https');
  return { type: 'url', url: url.toString() };
}

export function assertValidTrigger(value: unknown): AutomationTrigger {
  let raw = value;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      throw new AutomationError(400, 'INVALID_TRIGGER', '触发器 JSON 字符串无法解析');
    }
  }
  const trigger = normalizeTriggerInput(raw) as Record<string, unknown> | null;
  if (!trigger || typeof trigger !== 'object') throw new AutomationError(400, 'INVALID_TRIGGER', '触发器格式无效');
  if (trigger.type === 'manual') return { type: 'manual' };
  if (trigger.type === 'once') return parseOnceTrigger(trigger);
  if (trigger.type === 'schedule') return parseScheduleTrigger(trigger);
  if (trigger.type === 'file') return parseFileTrigger(trigger);
  if (trigger.type === 'url') return parseUrlTrigger(trigger);
  throw new AutomationError(400, 'INVALID_TRIGGER', '未知触发器类型');
}

export function triggerNeedsConfirmation(trigger: AutomationTrigger): boolean {
  return trigger.type === 'schedule' || trigger.type === 'file' || trigger.type === 'url';
}
export function triggerOccurrenceKey(trigger: AutomationTrigger, dueAt: number, value?: string): string {
  return `${trigger.type}:${value ?? dueAt}`;
}
