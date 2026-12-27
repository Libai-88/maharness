/**
 * MCP 自动重连与指数退避策略（对标 PM2 restart policy / systemd RestartSec 指数退避与抖动）。
 * 默认关闭自动重连（外部 stdio 进程反复拉起有配额/成本风险）；开启后严格排除 auth-required 状态，
 * 采用封顶指数退避 + ±20% 抖动防止重连风暴，达到 maxAttempts 后停止并保留诊断状态等待人工介入。
 */

export interface McpReconnectConfig {
  auto: boolean;
  maxAttempts: number;
  backoffMs: number;
  maxBackoffMs: number;
}

export const DEFAULT_RECONNECT_CONFIG: McpReconnectConfig = {
  auto: false,
  maxAttempts: 5,
  backoffMs: 2000,
  maxBackoffMs: 60_000,
};

export function normalizeReconnectConfig(raw: unknown): McpReconnectConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    auto: r.auto === true,
    maxAttempts: num(r.maxAttempts, DEFAULT_RECONNECT_CONFIG.maxAttempts, 1, 50),
    backoffMs: num(r.backoffMs, DEFAULT_RECONNECT_CONFIG.backoffMs, 200, 120_000),
    maxBackoffMs: num(r.maxBackoffMs, DEFAULT_RECONNECT_CONFIG.maxBackoffMs, 1000, 600_000),
  };
}

/** 计算第 attempt 次重试（从 1 开始）的延迟：封顶指数退避 + ±20% 抖动。 */
export function computeReconnectDelay(cfg: McpReconnectConfig, attempt: number, random: () => number = Math.random): number {
  const n = Math.max(1, Math.min(20, Math.floor(attempt)));
  const base = Math.min(cfg.maxBackoffMs, cfg.backoffMs * 2 ** (n - 1));
  const jitter = (random() - 0.5) * 0.4 * base;
  return Math.min(cfg.maxBackoffMs * 1.2, Math.max(200, Math.round(base + jitter)));
}

export interface ReconnectTargetView {
  name: string;
  state: 'connecting' | 'reconnecting' | 'connected' | 'error' | 'auth-required';
  reconnect: McpReconnectConfig;
}

interface RetryRecord {
  attempts: number;
  nextRetryAt: number;
  exhausted: boolean;
}

export class McpAutoReconnectSupervisor {
  private readonly records = new Map<string, RetryRecord>();
  private running = false;
  private timer: (() => void) | undefined;

  constructor(
    private readonly deps: {
      targets: () => ReconnectTargetView[];
      reconnectNow: (name: string) => Promise<boolean>;
      scheduleInterval?: (cb: () => void, ms: number) => () => void;
      now?: () => number;
      random?: () => number;
      onEvent?: (event: { type: string; server: string; attempt: number; nextDelayMs?: number; message: string }) => void;
    },
  ) {}

  start(intervalMs = 5000): void {
    if (this.running) return;
    this.running = true;
    const ms = Math.max(1000, intervalMs);
    if (this.deps.scheduleInterval) {
      this.timer = this.deps.scheduleInterval(() => void this.tick(), ms);
      return;
    }
    // 后台轮询定时器必须 unref：进程主循环（HTTP listen 等）负责保活，
    // 避免测试/CLI 场景无活跃任务时被空闲重连轮询句柄挂住退出。
    const handle = setInterval(() => {
      void this.tick();
    }, ms);
    handle.unref?.();
    this.timer = () => clearInterval(handle);
  }

  stop(): void {
    this.running = false;
    try {
      this.timer?.();
    } catch {
      /* 忽略定时器回收异常 */
    }
    this.timer = undefined;
    this.records.clear();
  }

  /** 手动「重置并立即重连」：清除退避历史与 exhausted 标记。 */
  resetServer(name: string): void {
    this.records.delete(name);
  }

  statusSnapshot(): Record<string, { attempts: number; nextRetryAt: number; exhausted: boolean }> {
    return Object.fromEntries(Array.from(this.records.entries()).map(([k, v]) => [k, { ...v }]));
  }

  private shouldAttempt(target: ReconnectTargetView, now: number): boolean {
    if (target.state === 'connected' || target.state === 'auth-required') {
      this.records.delete(target.name);
      return false;
    }
    if (target.state !== 'error' || !target.reconnect.auto) return false;
    const rec = this.records.get(target.name);
    if (rec?.exhausted) return false;
    return !rec || rec.nextRetryAt <= now;
  }

  private async attemptOne(target: ReconnectTargetView, now: number): Promise<void> {
    const rec = this.records.get(target.name);
    const attempt = (rec?.attempts ?? 0) + 1;
    if (attempt > target.reconnect.maxAttempts) {
      this.records.set(target.name, { attempts: rec?.attempts ?? target.reconnect.maxAttempts, nextRetryAt: 0, exhausted: true });
      this.deps.onEvent?.({ type: 'exhausted', server: target.name, attempt: attempt - 1, message: '自动重连次数已达上限，停止自动拉起' });
      return;
    }
    if (await this.deps.reconnectNow(target.name)) {
      this.records.delete(target.name);
      this.deps.onEvent?.({ type: 'recovered', server: target.name, attempt, message: '自动重连成功' });
      return;
    }
    const delayMs = computeReconnectDelay(target.reconnect, attempt, this.deps.random);
    const exhausted = attempt >= target.reconnect.maxAttempts;
    this.records.set(target.name, { attempts: attempt, nextRetryAt: exhausted ? 0 : now + delayMs, exhausted });
    this.deps.onEvent?.({
      type: exhausted ? 'exhausted' : 'retry-scheduled',
      server: target.name,
      attempt,
      nextDelayMs: exhausted ? 0 : delayMs,
      message: exhausted ? `第 ${attempt} 次重连失败，已达上限停止自动拉起` : `第 ${attempt} 次重连失败，${delayMs}ms 后重试`,
    });
  }

  async tick(): Promise<number> {
    if (!this.running) return 0;
    const now = (this.deps.now ?? Date.now)();
    let triggered = 0;
    for (const target of this.deps.targets()) {
      if (!this.shouldAttempt(target, now)) continue;
      triggered += 1;
      await this.attemptOne(target, now);
    }
    return triggered;
  }
}
