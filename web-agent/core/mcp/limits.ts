/** 单 MCP server 的调用配额（进程内、按 server 名共享）。 */
export class McpCallLimiter {
  private calls: number[] = [];
  private active = 0;
  private queue: Array<{
    signal?: AbortSignal;
    onAbort?: () => void;
    resolve: (ok: boolean) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private peakActive = 0;
  private queuedTotal = 0;
  private rejectedTotal = 0;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly maxPerMinute: number,
    private readonly maxConcurrent: number,
  ) {}

  acquire(): string | undefined {
    const now = Date.now();
    if (this.maxConcurrent > 0 && this.active >= this.maxConcurrent) {
      return `MCP server 并发调用超出配额（${this.maxConcurrent}）`;
    }
    if (this.maxPerMinute > 0) {
      this.calls = this.calls.filter((ts) => now - ts < 60_000);
      if (this.calls.length >= this.maxPerMinute) return `MCP server 调用频率超出配额（${this.maxPerMinute}/分钟）`;
      this.calls.push(now);
    }
    this.active++;
    this.peakActive = Math.max(this.peakActive, this.active);
    return undefined;
  }

  /**
   * 有界 FIFO 排队获取调用配额（供只读并行工具使用）：并发满或分钟窗口满时不立即硬拒，
   * 而是按到达顺序排队等待空位，支持 AbortSignal 取消与超时（默认 15s），队列上限 64 防爆内存。
   */
  async acquireAsync(signal?: AbortSignal, timeoutMs = 15_000): Promise<boolean> {
    if (signal?.aborted) return false;
    if (!this.queue.length && this.tryAcquireNow()) return true;
    if (this.queue.length >= 64) {
      this.rejectedTotal++;
      return false;
    }
    this.queuedTotal++;
    return new Promise<boolean>((resolve) => {
      const entry: (typeof this.queue)[number] = {
        signal,
        resolve,
        timer: setTimeout(
          () => {
            this.remove(entry);
            this.rejectedTotal++;
            resolve(false);
          },
          Math.max(50, timeoutMs),
        ),
      };
      if (signal) {
        entry.onAbort = () => {
          if (this.remove(entry)) {
            this.rejectedTotal++;
            clearTimeout(entry.timer);
            resolve(false);
          }
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
      this.drain();
    });
  }

  private tryAcquireNow(): boolean {
    return this.acquire() === undefined;
  }

  private remove(target: (typeof this.queue)[number]): boolean {
    const idx = this.queue.indexOf(target);
    if (idx < 0) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  private drain(): void {
    while (this.queue.length) {
      const next = this.queue[0]!;
      if (next.signal?.aborted) {
        this.queue.shift();
        clearTimeout(next.timer);
        if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
        next.resolve(false);
        continue;
      }
      if (!this.tryAcquireNow()) {
        this.scheduleWindowWake();
        return;
      }
      this.queue.shift();
      clearTimeout(next.timer);
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      next.resolve(true);
    }
    this.clearWakeTimer();
  }

  private scheduleWindowWake(): void {
    if (this.wakeTimer || !this.queue.length) return;
    if (this.maxPerMinute <= 0) return;
    const now = Date.now();
    const oldest = this.calls.reduce((min, ts) => (ts < min ? ts : min), now);
    const delay = Math.max(10, oldest + 60_000 - now + 10);
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = null;
        this.drain();
      },
      Math.min(delay, 30_000),
    );
  }

  private clearWakeTimer(): void {
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  release(): void {
    if (this.active > 0) this.active--;
    this.drain();
  }

  get activeCalls(): number {
    return this.active;
  }

  stats(): { active: number; queued: number; peakActive: number; queuedTotal: number; rejectedTotal: number } {
    return {
      active: this.active,
      queued: this.queue.length,
      peakActive: this.peakActive,
      queuedTotal: this.queuedTotal,
      rejectedTotal: this.rejectedTotal,
    };
  }
}
