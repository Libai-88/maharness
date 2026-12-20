import type { LLMMessage } from '../kernel/types';

/** 本地时区格式化为 YYYY-MM-DD HH:mm（分钟粒度；不含秒/ISO，避免同分钟请求出现不同字节）。 */
function formatMinute(now: number, timeZone: string): { local: string; weekday: string } {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(now));
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? '';
  return {
    local: `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`,
    weekday: get('weekday'),
  };
}

/**
 * Trusted clock context：始终作为「尾部临时上下文」发送（role=user + retention=ephemeral），
 * 不进入稳定头、不落历史、不参与 L1 promptKey。分钟粒度，同分钟内字节稳定。
 */
export function runtimeClockContext(now = Date.now(), requestedZone?: string): LLMMessage {
  const defaultZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let timeZone = requestedZone?.trim() || defaultZone;
  let formatted: { local: string; weekday: string };
  try {
    formatted = formatMinute(now, timeZone);
  } catch {
    timeZone = 'UTC';
    formatted = formatMinute(now, timeZone);
  }
  const zoneLabel = timeZone === 'UTC' ? 'UTC' : timeZone;
  return {
    role: 'user',
    content: `当前时间（运行环境）：${formatted.local}（${formatted.weekday}，${zoneLabel}）\n涉及相对日期、预约或截止时间时以此为准；用户指定其他时区时按其要求换算。`,
    context: {
      id: 'runtime-clock',
      source: 'runtime-clock',
      scope: 'runtime',
      trust: 'core',
      retention: 'ephemeral',
    },
  };
}
