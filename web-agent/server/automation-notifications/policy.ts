import { AutomationError } from '../automation-errors';
import type { AutomationAlert } from '../automation-alerts';
import type { NotifyChannel, NotifyDelivery, NotifyMatcher, NotifyPolicy, NotifyQuietHours, NotifyRouteRule, NotifySilence } from './types';

export const NOTIFY_LIMITS = {
  maxChannels: 32,
  maxSilences: 200,
  maxDeliveries: 500,
  maxMatchers: 12,
} as const;

export type AlertEventKind = 'firing' | 'resolved' | 'escalated' | 'test';

interface RouteDecision {
  decision: 'send' | 'suppressed' | 'inhibited' | 'quiet_held';
  channelIds: string[];
  reason?: string;
}

export function defaultNotifyPolicy(): NotifyPolicy {
  return {
    enabled: false,
    defaultChannelIds: [],
    routes: [],
    inhibitCritical: true,
    sendResolved: true,
    escalateAfterMinutes: 60,
    groupIntervalMs: 0,
    maxAttempts: 3,
    retryBaseMs: 2000,
    timeoutMs: 10000,
    quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: 'Asia/Shanghai', suppressCritical: false },
  };
}

export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
  } catch {
    throw new AutomationError(400, 'INVALID_TIMEZONE', `时区无效：${timeZone}`);
  }
}

function parseHm(value: unknown): number {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new AutomationError(400, 'INVALID_QUIET_HOURS', '免打扰时间须为 HH:mm 格式');
  }
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function localMinutesOfDay(now: number, timeZone: string): number {
  assertTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(
    new Date(now),
  );
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return Number(map.hour) * 60 + Number(map.minute);
}

/** 判断 now 是否落在免打扰窗口内（支持跨午夜，DST 按墙钟时间解析）。 */
export function isInQuietHours(now: number, quiet: NotifyQuietHours): boolean {
  if (!quiet.enabled) return false;
  const start = parseHm(quiet.start);
  const end = parseHm(quiet.end);
  const cur = localMinutesOfDay(now, quiet.timeZone);
  if (start === end) return false;
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

export function sanitizeMatchers(input: unknown): NotifyMatcher[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > NOTIFY_LIMITS.maxMatchers) {
    throw new AutomationError(400, 'INVALID_MATCHERS', `匹配器须为 1-${NOTIFY_LIMITS.maxMatchers} 项数组`);
  }
  return input.map((raw) => {
    const item = raw as Partial<NotifyMatcher>;
    if (!item || !['automationId', 'severity', 'message', 'status'].includes(String(item.field))) {
      throw new AutomationError(400, 'INVALID_MATCHERS', '匹配字段须为 automationId/severity/message/status');
    }
    if (!item.op || !['eq', 'neq', 'regex'].includes(item.op)) throw new AutomationError(400, 'INVALID_MATCHERS', '匹配操作符无效');
    const value = typeof item.value === 'string' ? item.value.slice(0, 200) : '';
    if (!value) throw new AutomationError(400, 'INVALID_MATCHERS', '匹配值不能为空');
    if (item.op === 'regex') assertSafeRegex(value);
    return { field: item.field as NotifyMatcher['field'], op: item.op, value };
  });
}

function assertSafeRegex(pattern: string): void {
  // 简单拒绝嵌套量词，防 ReDoS 指数回溯（对齐 Alertmanager/RE2 安全匹配思路）
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern) || /(\w\\?\w?)\{\d+,\}\{\d+/.test(pattern)) {
    throw new AutomationError(400, 'UNSAFE_REGEX', '正则包含高风险嵌套量词（ReDoS 防护）');
  }
  try {
    new RegExp(pattern);
  } catch {
    throw new AutomationError(400, 'INVALID_REGEX', '正则表达式无法编译');
  }
}

export function matchesMatchers(target: Record<string, string>, matchers: NotifyMatcher[]): boolean {
  return matchers.every((m) => {
    const actual = String(target[m.field] ?? '');
    if (m.op === 'eq') return actual === m.value;
    if (m.op === 'neq') return actual !== m.value;
    return new RegExp(m.value).test(actual);
  });
}

function targetOf(alert: Pick<AutomationAlert, 'automationId' | 'severity' | 'message' | 'status'>): Record<string, string> {
  return { automationId: alert.automationId, severity: alert.severity, message: alert.message, status: alert.status };
}

export function silenceState(s: NotifySilence, now: number): 'pending' | 'active' | 'expired' {
  if (now < s.startsAt) return 'pending';
  if (now >= s.endsAt) return 'expired';
  return 'active';
}

function activeSilence(alert: AutomationAlert, silences: NotifySilence[], now: number): NotifySilence | undefined {
  const target = targetOf(alert);
  return silences.find((s) => s.tenantId === alert.tenantId && silenceState(s, now) === 'active' && matchesMatchers(target, s.matchers));
}

function routeChannels(alert: AutomationAlert, rules: NotifyRouteRule[]): { ids: string[]; matched: boolean } {
  const target = targetOf(alert);
  const out: string[] = [];
  let matched = false;
  for (const rule of rules) {
    if (!matchesMatchers(target, rule.matchers)) continue;
    matched = true;
    for (const id of rule.channelIds) if (!out.includes(id)) out.push(id);
    if (!rule.continue) break;
  }
  return { ids: out, matched };
}

function isInhibited(alert: AutomationAlert, event: AlertEventKind, policy: NotifyPolicy, activeAlerts: AutomationAlert[]): boolean {
  if (!policy.inhibitCritical || event === 'test' || alert.severity !== 'warning') return false;
  return activeAlerts.some(
    (a) =>
      a.tenantId === alert.tenantId &&
      a.automationId === alert.automationId &&
      a.severity === 'critical' &&
      a.status !== 'resolved' &&
      a.id !== alert.id,
  );
}

/** Alertmanager 风格路由决策：静默 -> 抑制 -> 免打扰窗口（critical 可穿透） -> 分流规则/默认渠道。 */
export function evaluateAlertRouting(input: {
  alert: AutomationAlert;
  event: AlertEventKind;
  policy: NotifyPolicy;
  channels: NotifyChannel[];
  silences: NotifySilence[];
  activeAlerts: AutomationAlert[];
  now: number;
}): RouteDecision {
  const { alert, event, policy, channels, silences, activeAlerts, now } = input;
  if (!policy.enabled && event !== 'test') return { decision: 'inhibited', channelIds: [], reason: '外部通知总开关未启用' };
  if (event === 'resolved' && !policy.sendResolved) return { decision: 'inhibited', channelIds: [], reason: '未启用恢复通知' };
  if (event !== 'test' && activeSilence(alert, silences, now)) {
    return { decision: 'suppressed', channelIds: [], reason: '命中生效中的静默规则' };
  }
  if (isInhibited(alert, event, policy, activeAlerts)) {
    return { decision: 'inhibited', channelIds: [], reason: '被同自动化活跃 critical 告警抑制' };
  }
  const routed = routeChannels(alert, policy.routes);
  const ids = routed.matched ? routed.ids : policy.defaultChannelIds;
  const valid = [...new Set(ids)].filter((id) => channels.some((c) => c.id === id && c.tenantId === alert.tenantId && c.enabled));
  if (!valid.length)
    return { decision: 'inhibited', channelIds: [], reason: routed.matched ? '路由渠道均停用或不存在' : '未配置默认通知渠道' };
  if (isInQuietHours(now, policy.quietHours) && (alert.severity !== 'critical' || policy.quietHours.suppressCritical)) {
    return { decision: 'quiet_held', channelIds: valid, reason: '处于免打扰时段，待时段结束后补发' };
  }
  return { decision: 'send', channelIds: valid };
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new AutomationError(400, 'INVALID_NOTIFY_POLICY', `参数需为 ${min}-${max} 的整数`);
  return value === undefined ? fallback : n;
}

function sanitizeQuiet(input: unknown, base: NotifyQuietHours): NotifyQuietHours {
  const raw = (input ?? {}) as Partial<NotifyQuietHours>;
  const merged = { ...base, ...raw };
  const start = typeof merged.start === 'string' ? merged.start : base.start;
  const end = typeof merged.end === 'string' ? merged.end : base.end;
  parseHm(start);
  parseHm(end);
  const timeZone = String(merged.timeZone || base.timeZone);
  assertTimeZone(timeZone);
  return {
    enabled: Boolean(merged.enabled),
    start,
    end,
    timeZone,
    suppressCritical: Boolean(merged.suppressCritical),
  };
}

function sanitizeRoutes(input: unknown, channels: NotifyChannel[], tenantId: string): NotifyRouteRule[] {
  if (!Array.isArray(input) || input.length > 32) throw new AutomationError(400, 'INVALID_ROUTES', '分流规则最多 32 条');
  return input.map((raw, idx) => {
    const item = raw as Partial<NotifyRouteRule>;
    const matchers = sanitizeMatchers(item?.matchers);
    const channelIds = Array.isArray(item.channelIds)
      ? item.channelIds.filter((id) => channels.some((c) => c.id === id && c.tenantId === tenantId))
      : [];
    if (!channelIds.length) throw new AutomationError(400, 'INVALID_ROUTES', '分流规则至少选择一个有效通知渠道');
    return {
      id: typeof item.id === 'string' && item.id ? item.id : `route-${idx + 1}`,
      name: String(item.name ?? `规则 ${idx + 1}`).slice(0, 80),
      matchers,
      channelIds,
      continue: Boolean(item.continue),
    };
  });
}

export function sanitizePolicyInput(input: unknown, current: NotifyPolicy, channels: NotifyChannel[], tenantId: string): NotifyPolicy {
  const raw = (input ?? {}) as Partial<NotifyPolicy>;
  const merged = { ...current, ...raw };
  const defaultChannelIds = Array.isArray(merged.defaultChannelIds)
    ? [...new Set(merged.defaultChannelIds.filter((id) => channels.some((c) => c.id === id && c.tenantId === tenantId)))].slice(0, 16)
    : [];
  return {
    enabled: Boolean(merged.enabled),
    defaultChannelIds,
    routes: raw.routes !== undefined ? sanitizeRoutes(raw.routes, channels, tenantId) : current.routes,
    inhibitCritical: merged.inhibitCritical !== false,
    sendResolved: merged.sendResolved !== false,
    escalateAfterMinutes: boundedInt(merged.escalateAfterMinutes, 60, 0, 10080),
    groupIntervalMs: boundedInt(merged.groupIntervalMs, 0, 0, 3_600_000),
    maxAttempts: boundedInt(merged.maxAttempts, 3, 1, 5),
    retryBaseMs: boundedInt(merged.retryBaseMs, 2000, 50, 300_000),
    timeoutMs: boundedInt(merged.timeoutMs, 10_000, 100, 60_000),
    quietHours: sanitizeQuiet(raw.quietHours, current.quietHours),
    updatedAt: Date.now(),
  };
}

export function formatDeliveryContent(
  alert: Pick<AutomationAlert, 'automationId' | 'severity' | 'message' | 'occurrenceCount' | 'lastRunId'>,
  event: AlertEventKind,
): { title: string; body: string } {
  const label =
    event === 'resolved'
      ? '已恢复'
      : event === 'escalated'
        ? '已升级严重'
        : event === 'test'
          ? '连通测试'
          : alert.severity === 'critical'
            ? '严重告警'
            : '告警提醒';
  const title = `[maharness ${label}] 自动化 ${alert.automationId}`;
  const lines = [`级别：${alert.severity}`, `状态：${label}`, `累计失败次数：${alert.occurrenceCount}`, `详情：${alert.message}`];
  if (alert.lastRunId) lines.push(`最近运行：${alert.lastRunId}`);
  return { title, body: lines.join('\n') };
}

export function combineDeliveries(list: NotifyDelivery[]): { title: string; body: string } {
  if (list.length === 1) return { title: list[0]!.title, body: list[0]!.body };
  const first = list[0]!;
  const lines = [`以下 ${list.length} 条通知合并发送（Alertmanager group 聚合）：`, ''];
  for (const item of list) lines.push(`- ${item.title}`, `  ${item.body.split('\n').slice(-2).join(' | ')}`, '');
  return { title: `[maharness 聚合通知] 共 ${list.length} 条（来源 ${first.automationId} 等）`, body: lines.join('\n').trim() };
}
