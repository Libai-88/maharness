// 自动化韧性策略：失败重试（带指数退避）与错过计划的补跑窗口。
export interface AutomationRetryPolicy {
  /** 含首次执行在内最多尝试次数；1 表示不自动重试。 */
  maxAttempts: number;
  /** 第一次失败后的等待毫秒数。 */
  backoffMs: number;
  /** 每次重试等待时间的指数倍率。 */
  backoffMultiplier: number;
}

export type ResilienceParseResult<T> = { ok: true; value: T } | { ok: false; message: string };

export const DEFAULT_RETRY_POLICY: AutomationRetryPolicy = { maxAttempts: 1, backoffMs: 60_000, backoffMultiplier: 2 };
export const DEFAULT_MISFIRE_GRACE_MS = 24 * 60 * 60_000;

const MIN_RETRY_ATTEMPTS = 1;
const MAX_RETRY_ATTEMPTS = 5;
const MAX_RETRY_BACKOFF_MS = 60 * 60_000;
const MAX_RETRY_MULTIPLIER = 10;
const MAX_RETRY_DELAY_MS = 24 * 60 * 60_000;
const MAX_MISFIRE_GRACE_MS = 7 * 24 * 60 * 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidAttempts(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_RETRY_ATTEMPTS && value <= MAX_RETRY_ATTEMPTS;
}

function isValidBackoff(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_RETRY_BACKOFF_MS;
}

function isValidMultiplier(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= MAX_RETRY_MULTIPLIER;
}

function isValidGrace(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_MISFIRE_GRACE_MS;
}

export function normalizeRetryPolicy(
  value: unknown,
  base: AutomationRetryPolicy = DEFAULT_RETRY_POLICY,
): ResilienceParseResult<AutomationRetryPolicy> {
  if (value === undefined) return { ok: true, value: { ...base } };
  if (!isRecord(value)) return { ok: false, message: '重试策略格式无效' };
  const maxAttempts = value.maxAttempts === undefined ? base.maxAttempts : value.maxAttempts;
  if (!isValidAttempts(maxAttempts)) {
    return { ok: false, message: `最大尝试次数需为 ${MIN_RETRY_ATTEMPTS}-${MAX_RETRY_ATTEMPTS} 的整数` };
  }
  const backoffMs = value.backoffMs === undefined ? base.backoffMs : value.backoffMs;
  if (!isValidBackoff(backoffMs)) {
    return { ok: false, message: `首次重试等待需在 0-${MAX_RETRY_BACKOFF_MS} 毫秒内` };
  }
  const backoffMultiplier = value.backoffMultiplier === undefined ? base.backoffMultiplier : value.backoffMultiplier;
  if (!isValidMultiplier(backoffMultiplier)) {
    return { ok: false, message: `退避倍率需在 1-${MAX_RETRY_MULTIPLIER} 之间` };
  }
  return { ok: true, value: { maxAttempts, backoffMs, backoffMultiplier: Math.round(backoffMultiplier * 100) / 100 } };
}

export function normalizeMisfireGraceMs(value: unknown, base = DEFAULT_MISFIRE_GRACE_MS): ResilienceParseResult<number> {
  if (value === undefined) return { ok: true, value: base };
  if (!isValidGrace(value)) {
    return { ok: false, message: `补跑窗口需在 0-${MAX_MISFIRE_GRACE_MS} 毫秒内（0 表示不补跑）` };
  }
  return { ok: true, value };
}

export function retryDelayMs(policy: AutomationRetryPolicy, failedAttempt: number): number {
  const exponent = Math.max(0, Math.trunc(failedAttempt) - 1);
  const raw = policy.backoffMs * policy.backoffMultiplier ** exponent;
  if (!Number.isFinite(raw)) return MAX_RETRY_DELAY_MS;
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, Math.round(raw)));
}

export function formatResilienceDuration(ms: number): string {
  if (ms <= 0) return '立即';
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟`;
  if (ms < 86_400_000) {
    const hours = ms / 3_600_000;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
  }
  const days = ms / 86_400_000;
  return `${Number.isInteger(days) ? days : days.toFixed(1)} 天`;
}

export function describeMisfireSkip(graceMs: number): string {
  if (graceMs <= 0) return '已关闭补跑，错过计划时间';
  return `已超过 ${formatResilienceDuration(graceMs)}补跑窗口`;
}
