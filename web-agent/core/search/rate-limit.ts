/**
 * 站点级礼貌抓取限速器（对标 Firecrawl / SearXNG 的 per-domain 限速与并发约束）：
 * - 同一 hostname 两次请求起始间隔 ≥ minIntervalMs（默认 300ms）；
 * - 同一 hostname 并发 ≤ maxPerHost（默认 2），全局并发 ≤ maxTotal（默认 8）；
 * - FIFO 有界队列（默认最多排队 64 个），支持 AbortSignal 取消与释放幂等。
 */

interface QueueItem {
  host: string;
  signal?: AbortSignal;
  enqueuedAt: number;
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  onAbort?: () => void;
}

export interface SiteRateLimiterOptions {
  minIntervalMs?: number;
  maxPerHost?: number;
  maxTotal?: number;
  maxQueue?: number;
  now?: () => number;
}

export class SiteRateLimiter {
  private readonly minIntervalMs: number;
  private readonly maxPerHost: number;
  private readonly maxTotal: number;
  private readonly maxQueue: number;
  private readonly now: () => number;
  private readonly activeByHost = new Map<string, number>();
  private readonly nextAtByHost = new Map<string, number>();
  private activeTotal = 0;
  private queue: QueueItem[] = [];
  private totalAcquired = 0;
  private rejectedCount = 0;

  constructor(opts: SiteRateLimiterOptions = {}) {
    this.minIntervalMs = Math.max(0, opts.minIntervalMs ?? 300);
    this.maxPerHost = Math.max(1, opts.maxPerHost ?? 2);
    this.maxTotal = Math.max(1, opts.maxTotal ?? 8);
    this.maxQueue = Math.max(1, opts.maxQueue ?? 64);
    this.now = opts.now ?? (() => Date.now());
  }

  private static hostOf(url: string): string {
    try {
      return new URL(url).hostname.toLowerCase() || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async acquire(url: string, signal?: AbortSignal): Promise<() => void> {
    const host = SiteRateLimiter.hostOf(url);
    if (signal?.aborted) throw new Error(`抓取已取消（${host}）`);
    return new Promise<() => void>((resolve, reject) => {
      const item: QueueItem = { host, signal, enqueuedAt: this.now(), resolve, reject };
      if (signal) {
        item.onAbort = () => {
          const idx = this.queue.indexOf(item);
          if (idx >= 0) this.queue.splice(idx, 1);
          this.rejectedCount++;
          reject(new Error(`抓取排队被取消（${host}）`));
        };
        signal.addEventListener('abort', item.onAbort, { once: true });
      }
      if (this.queue.length >= this.maxQueue) {
        signal?.removeEventListener('abort', item.onAbort!);
        this.rejectedCount++;
        reject(new Error(`站点限速队列已满（>${this.maxQueue}），请稍后重试`));
        return;
      }
      this.queue.push(item);
      this.drain();
    });
  }

  /** 包装一次异步抓取，自动释放名额（即使抛错/取消也释放） */
  async run<T>(url: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(url, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private canStart(host: string): boolean {
    if (this.activeTotal >= this.maxTotal) return false;
    if ((this.activeByHost.get(host) ?? 0) >= this.maxPerHost) return false;
    return this.now() >= (this.nextAtByHost.get(host) ?? 0);
  }

  private drain(): void {
    let progressed = true;
    while (progressed && this.queue.length) {
      progressed = false;
      const idx = this.queue.findIndex((item) => this.canStart(item.host));
      if (idx < 0) break;
      const [item] = this.queue.splice(idx, 1);
      if (!item) break;
      if (item.onAbort) item.signal?.removeEventListener('abort', item.onAbort);
      const now = this.now();
      this.activeTotal++;
      this.activeByHost.set(item.host, (this.activeByHost.get(item.host) ?? 0) + 1);
      this.nextAtByHost.set(item.host, now + this.minIntervalMs);
      this.totalAcquired++;
      let released = false;
      item.resolve(() => {
        if (released) return;
        released = true;
        this.activeTotal = Math.max(0, this.activeTotal - 1);
        this.activeByHost.set(item.host, Math.max(0, (this.activeByHost.get(item.host) ?? 1) - 1));
        this.drain();
      });
      progressed = true;
    }
    if (this.queue.length && this.minIntervalMs > 0 && this.activeTotal < this.maxTotal) {
      const soonest = Math.min(...this.queue.map((item) => this.nextAtByHost.get(item.host) ?? this.now()));
      const delay = Math.max(5, soonest - this.now());
      setTimeout(() => this.drain(), delay);
    }
  }

  stats(): { queued: number; activeTotal: number; activeHosts: number; totalAcquired: number; rejected: number } {
    return {
      queued: this.queue.length,
      activeTotal: this.activeTotal,
      activeHosts: [...this.activeByHost.values()].filter((n) => n > 0).length,
      totalAcquired: this.totalAcquired,
      rejected: this.rejectedCount,
    };
  }
}

/** 插件级共享限速器：避免多个工具实例各自为政打爆同一站点 */
export const sharedSiteRateLimiter = new SiteRateLimiter({ minIntervalMs: 300, maxPerHost: 2, maxTotal: 8 });
