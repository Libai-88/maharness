// core/subagent/external/local-engine-scheduler.ts —— 单机本地引擎并发治理（无跨主机概念）。
// 负责并发上限、启动间隔、排队上限、限流冷却与可取消排队；状态只存在进程内。
import type { EngineRuntimeStatus, ExternalAgentFailure } from './types';

export interface EngineSchedulerConfig {
  maxConcurrency: number;
  minIntervalMs: number;
  rateLimitCooldownMs: number;
  queueLimit: number;
}

export interface EngineLease {
  readonly waitedMs: number;
  release(): void;
}

export class EngineQueueError extends Error {
  constructor(
    readonly code: 'cancelled' | 'engine_busy',
    message: string,
  ) {
    super(message);
    this.name = 'EngineQueueError';
  }
}

interface QueueWaiter {
  enqueuedAt: number;
  resolve: (lease: EngineLease) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

export class LocalEngineScheduler {
  private readonly queue: QueueWaiter[] = [];
  private readonly config: EngineSchedulerConfig;
  private readonly now: () => number;
  private active = 0;
  private nextStartAt = 0;
  private cooldownUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastFailure: ExternalAgentFailure | undefined;
  private lastFailureAt: number | undefined;
  private lastDurationMs: number | undefined;

  constructor(config: EngineSchedulerConfig, now: () => number = Date.now) {
    this.config = { ...config };
    this.now = now;
  }

  private canStart(now: number): boolean {
    return this.active < this.config.maxConcurrency && now >= this.nextStartAt && now >= this.cooldownUntil;
  }

  private createLease(now: number, enqueuedAt: number): EngineLease {
    this.active += 1;
    this.nextStartAt = now + this.config.minIntervalMs;
    let released = false;
    return {
      waitedMs: Math.max(0, now - enqueuedAt),
      release: () => {
        if (released) return;
        released = true;
        this.active = Math.max(0, this.active - 1);
        this.pump();
      },
    };
  }

  private detach(waiter: QueueWaiter): void {
    if (waiter.onAbort && waiter.signal) waiter.signal.removeEventListener('abort', waiter.onAbort);
    waiter.onAbort = undefined;
  }

  private abortWaiter(waiter: QueueWaiter): void {
    if (waiter.settled) return;
    waiter.settled = true;
    const index = this.queue.indexOf(waiter);
    if (index >= 0) this.queue.splice(index, 1);
    this.detach(waiter);
    waiter.reject(new EngineQueueError('cancelled', '本地引擎调用已取消'));
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pump(): void {
    this.clearTimer();
    let now = this.now();
    while (this.queue.length > 0 && this.canStart(now)) {
      const waiter = this.queue.shift();
      if (!waiter) break;
      if (waiter.settled) continue;
      waiter.settled = true;
      this.detach(waiter);
      waiter.resolve(this.createLease(now, waiter.enqueuedAt));
      now = this.now();
    }
    if (this.queue.length === 0 || this.active >= this.config.maxConcurrency) return;
    const dueAt = Math.max(this.nextStartAt, this.cooldownUntil);
    if (dueAt > now) {
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.pump();
        },
        Math.max(1, dueAt - now),
      );
    }
  }

  /** 申请一个执行名额；排队满立即报 engine_busy，等待中取消抛 cancelled。 */
  acquire(signal?: AbortSignal): Promise<EngineLease> {
    if (signal?.aborted) return Promise.reject(new EngineQueueError('cancelled', '本地引擎调用已取消'));
    const now = this.now();
    if (this.queue.length === 0 && this.canStart(now)) return Promise.resolve(this.createLease(now, now));
    if (this.queue.length >= this.config.queueLimit) {
      return Promise.reject(new EngineQueueError('engine_busy', `本地引擎排队已满（上限 ${this.config.queueLimit}）`));
    }
    return new Promise<EngineLease>((resolve, reject) => {
      const waiter: QueueWaiter = { enqueuedAt: this.now(), resolve, reject, signal, settled: false };
      if (signal) {
        waiter.onAbort = () => this.abortWaiter(waiter);
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
      this.pump();
    });
  }

  /** 记录一次引擎结果；命中限流时进入冷却并唤醒等待者重排定时器。 */
  recordResult(result: { ok: boolean; failure?: ExternalAgentFailure; durationMs: number; retryAfterMs?: number }): void {
    this.lastDurationMs = result.durationMs;
    if (!result.ok) {
      this.lastFailure = result.failure ?? 'nonzero_exit';
      this.lastFailureAt = this.now();
    }
    if (result.failure !== 'rate_limited') return;
    const cooldownMs = Math.max(this.config.rateLimitCooldownMs, result.retryAfterMs ?? 0);
    if (cooldownMs > 0) this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + cooldownMs);
    this.pump();
  }

  snapshot(engineId: string, enabled = true): EngineRuntimeStatus {
    const now = this.now();
    return {
      engineId,
      enabled,
      running: this.active,
      queued: this.queue.length,
      maxConcurrency: this.config.maxConcurrency,
      maxQueue: this.config.queueLimit,
      minIntervalMs: this.config.minIntervalMs,
      rateLimitCooldownMs: this.config.rateLimitCooldownMs,
      cooldownRemainingMs: Math.max(0, this.cooldownUntil - now),
      nextStartInMs: Math.max(0, this.nextStartAt - now),
      ...(this.lastFailure !== undefined ? { lastFailure: this.lastFailure } : {}),
      ...(this.lastFailureAt !== undefined ? { lastFailureAt: this.lastFailureAt } : {}),
      ...(this.lastDurationMs !== undefined ? { lastDurationMs: this.lastDurationMs } : {}),
    };
  }
}
