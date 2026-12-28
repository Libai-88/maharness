/**
 * Provider 限流/上游故障退避观测（对标 LiteLLM Router cooldown 观测与 OpenTelemetry retry metrics）。
 * 记录每个供应商最近 429/5xx、累计退避次数、当前退避延迟与下次可重试时间；
 * 成功调用会清除当前冷却状态但保留历史计数，供设置页「观测与成本」排障使用。
 */
export interface ProviderRateLimitState {
  providerId: string;
  /** HTTP 429 累计次数 */
  rateLimitHits: number;
  /** HTTP 5xx 累计次数 */
  serverErrorHits: number;
  /** 已实际调度退避重试的次数 */
  backoffCount: number;
  /** 连续退避次数（成功后归零） */
  consecutiveBackoffs: number;
  lastStatus?: number;
  lastBackoffMs: number;
  currentDelayMs: number;
  lastHitAt?: number;
  lastSuccessAt?: number;
  nextRetryAt?: number;
  lastError?: string;
}

export interface ProviderRateLimitSnapshot extends ProviderRateLimitState {
  coolingDown: boolean;
  retryInMs: number;
}

const MAX_TRACKED_PROVIDERS = 200;
const MAX_DELAY_MS = 5 * 60_000;

const STATE_KEY = Symbol.for('maharness.chat.providerRateLimits');
const holder = globalThis as unknown as Record<symbol, Map<string, ProviderRateLimitState> | undefined>;
const existingStates = holder[STATE_KEY];
const states = existingStates ?? new Map<string, ProviderRateLimitState>();
if (!existingStates) holder[STATE_KEY] = states;

function boundedDelay(delayMs: number): number {
  if (!Number.isFinite(delayMs) || delayMs <= 0) return 0;
  return Math.min(MAX_DELAY_MS, Math.round(delayMs));
}

function retryCounters(prev: ProviderRateLimitState | undefined, status: number, willRetry: boolean) {
  return {
    rateLimitHits: (prev?.rateLimitHits ?? 0) + (status === 429 ? 1 : 0),
    serverErrorHits: (prev?.serverErrorHits ?? 0) + (status === 429 ? 0 : 1),
    backoffCount: (prev?.backoffCount ?? 0) + (willRetry ? 1 : 0),
    consecutiveBackoffs: willRetry ? (prev?.consecutiveBackoffs ?? 0) + 1 : 0,
  };
}

function buildNextState(
  providerId: string,
  prev: ProviderRateLimitState | undefined,
  input: { status: number; delay: number; willRetry: boolean; message?: string; now: number },
): ProviderRateLimitState {
  const counters = retryCounters(prev, input.status, input.willRetry);
  return {
    providerId,
    ...counters,
    lastStatus: input.status,
    lastBackoffMs: input.willRetry ? input.delay : (prev?.lastBackoffMs ?? 0),
    currentDelayMs: input.willRetry ? input.delay : 0,
    lastHitAt: input.now,
    ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
    ...(input.willRetry ? { nextRetryAt: input.now + input.delay } : {}),
    ...(input.message ? { lastError: input.message.slice(0, 200) } : {}),
  };
}

/** 记录一次 429/5xx；仅当本次会重试时累计退避次数并设置 nextRetryAt。 */
export function noteProviderRetry(
  providerId: string,
  status: number,
  delayMs: number,
  willRetry: boolean,
  message?: string,
  now = Date.now(),
): ProviderRateLimitState | undefined {
  if (!providerId || (status !== 429 && status < 500)) return states.get(providerId);
  const prev = states.get(providerId);
  if (!prev && states.size >= MAX_TRACKED_PROVIDERS) {
    const oldest = states.keys().next().value;
    if (oldest !== undefined) states.delete(oldest);
  }
  const next = buildNextState(providerId, prev, { status, delay: boundedDelay(delayMs), willRetry, message, now });
  states.set(providerId, next);
  return next;
}

/** 成功响应：清除当前冷却与连续退避计数，保留历史统计。 */
export function noteProviderResponseOk(providerId: string, now = Date.now()): boolean {
  const prev = states.get(providerId);
  if (!prev) return false;
  states.set(providerId, {
    ...prev,
    consecutiveBackoffs: 0,
    currentDelayMs: 0,
    lastSuccessAt: now,
    nextRetryAt: undefined,
  });
  return true;
}

/** 当前快照：附带 coolingDown/retryInMs 派生字段，按命中总数与最近命中倒序。 */
export function providerRateLimitSnapshot(now = Date.now()): ProviderRateLimitSnapshot[] {
  return [...states.values()]
    .map((state) => {
      const retryInMs = state.nextRetryAt ? Math.max(0, state.nextRetryAt - now) : 0;
      return { ...state, retryInMs, coolingDown: retryInMs > 0 };
    })
    .sort((a, b) => b.rateLimitHits + b.serverErrorHits - (a.rateLimitHits + a.serverErrorHits) || (b.lastHitAt ?? 0) - (a.lastHitAt ?? 0));
}

/** 测试隔离用：清空内存态。 */
export function resetProviderRateLimits(): void {
  states.clear();
}
