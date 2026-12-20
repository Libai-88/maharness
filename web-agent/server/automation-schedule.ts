import type { AutomationTrigger } from './automations';
import { AutomationError } from './automations';

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function zonedParts(timestamp: number, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(timestamp));
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(value.weekday));
  return {
    year: Number(value.year),
    month: Number(value.month),
    day: Number(value.day),
    hour: Number(value.hour),
    minute: Number(value.minute),
    weekday,
  };
}

/**
 * Resolve local wall-clock time with deterministic DST policy: gaps shift
 * forward by the skipped interval (for example 02:30 to 03:30); overlaps use
 * the earlier occurrence.
 */
function localToUtc(parts: Omit<ZonedParts, 'weekday'>, timeZone: string): number {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const actual = zonedParts(guess, timeZone);
    const rendered = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const delta = target - rendered;
    if (!delta) break;
    guess += delta;
  }
  return guess;
}

function dateKey(parts: ZonedParts): string {
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function nextScheduleOccurrence(trigger: Extract<AutomationTrigger, { type: 'schedule' }>, after: number): number {
  if (trigger.startAt !== undefined && trigger.startAt > after) return trigger.startAt;
  const [hour, minute] = trigger.time.split(':').map(Number);
  const start = new Date(`${dateKey(zonedParts(after, trigger.timeZone))}T00:00:00Z`);
  for (let offset = 0; offset < 370; offset++) {
    const localDate = new Date(start.getTime() + offset * 86_400_000);
    const year = localDate.getUTCFullYear(),
      month = localDate.getUTCMonth() + 1,
      day = localDate.getUTCDate();
    const weekday = localDate.getUTCDay();
    if (trigger.recurrence === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    if (trigger.recurrence === 'weekly' && weekday !== (trigger.dayOfWeek ?? 1) % 7) continue;
    if (trigger.recurrence === 'monthly') {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      if (day !== Math.min(trigger.dayOfMonth ?? 1, lastDay)) continue;
    }
    const candidate = localToUtc({ year, month, day, hour, minute }, trigger.timeZone);
    if (candidate > after) return candidate;
  }
  throw new AutomationError(400, 'INVALID_RECURRENCE', '无法计算下一次运行时间');
}

export function nextTriggerTime(trigger: AutomationTrigger, after: number): number | undefined {
  if (trigger.type === 'once') return trigger.at > after ? trigger.at : undefined;
  if (trigger.type === 'schedule') return nextScheduleOccurrence(trigger, after);
  return undefined;
}
