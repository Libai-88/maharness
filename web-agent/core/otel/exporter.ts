/**
 * 生产级 OTLP/HTTP 批导出器（对标 OpenTelemetry JS SDK BatchSpanProcessor）。
 * 特性：有界队列满背压丢弃计数、批量大小阈值触发、定时 flush（unref 不阻塞退出）、
 * 串行单飞 drain 不丢批、429/408/5xx 与网络错误指数退避重试（尊重 Retry-After）、
 * 失败批次不阻塞后续批次（防 poison pill）、导出成功/失败/重试/丢弃指标自观测。
 */
import type { TraceStep } from '../../kernel/plugin-api';
import { toOtlpPayload } from './payload';

export interface OtelExporterConfig {
  endpoint: string;
  serviceName: string;
  headers: Record<string, string>;
  maxQueueSize: number;
  maxBatchSize: number;
  flushIntervalMs: number;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
}

export interface OtelExportMetrics {
  queueDepth: number;
  exportedSpans: number;
  exportedBatches: number;
  failedBatches: number;
  failedSpans: number;
  droppedSpans: number;
  retriedRequests: number;
  sending: boolean;
  lastError?: string;
  lastExportAt?: number;
}

export function normalizeOtlpTracesUrl(endpoint: string): string {
  const clean = endpoint.trim().replace(/\/+$/, '');
  if (!clean) return '';
  return /\/v1\/traces$/i.test(clean) ? clean : `${clean}/v1/traces`;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class OtelBatchExporter {
  private queue: TraceStep[] = [];
  private timer?: NodeJS.Timeout;
  private inFlight: Promise<void> = Promise.resolve();
  private sending = false;
  private closed = false;
  private exportedSpans = 0;
  private exportedBatches = 0;
  private failedBatches = 0;
  private failedSpans = 0;
  private droppedSpans = 0;
  private retriedRequests = 0;
  private lastError?: string;
  private lastExportAt?: number;

  constructor(
    private readonly cfg: OtelExporterConfig,
    private readonly deps: {
      fetchImpl?: FetchLike;
      sleep?: (ms: number) => Promise<void>;
      onError?: (msg: string) => void;
    } = {},
  ) {
    const ms = Math.max(500, cfg.flushIntervalMs);
    this.timer = setInterval(() => {
      void this.flush();
    }, ms);
    this.timer.unref?.();
  }

  get url(): string {
    return normalizeOtlpTracesUrl(this.cfg.endpoint);
  }

  push(step: TraceStep): boolean {
    if (this.closed || !this.url) return false;
    if (this.queue.length >= Math.max(1, this.cfg.maxQueueSize)) {
      this.droppedSpans++;
      return false;
    }
    this.queue.push(step);
    if (this.queue.length >= Math.max(1, this.cfg.maxBatchSize)) void this.flush();
    return true;
  }

  flush(): Promise<void> {
    const run = () => this.drain();
    this.inFlight = this.inFlight.then(run, run);
    return this.inFlight;
  }

  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (!this.closed && this.queue.length > 0) {
        const batch = this.queue.splice(0, Math.max(1, this.cfg.maxBatchSize));
        await this.deliverWithRetry(batch);
      }
    } finally {
      this.sending = false;
    }
  }

  private retryDelayMs(header: string | null, attempt: number): number {
    if (header) {
      const sec = Number(header);
      if (Number.isFinite(sec) && sec >= 0) return Math.min(30_000, sec * 1000);
      const at = Date.parse(header);
      if (Number.isFinite(at)) return Math.min(30_000, Math.max(0, at - Date.now()));
    }
    return Math.min(30_000, this.cfg.retryBaseMs * 2 ** attempt);
  }

  private async postOnce(payload: string): Promise<Response> {
    const fetchImpl: FetchLike = this.deps.fetchImpl ?? fetch;
    return fetchImpl(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.cfg.headers },
      body: payload,
      signal: AbortSignal.timeout(Math.max(500, this.cfg.timeoutMs)),
    });
  }

  private async deliverWithRetry(batch: TraceStep[]): Promise<void> {
    const payload = JSON.stringify(toOtlpPayload(batch, this.cfg.serviceName));
    const maxAttempts = Math.max(1, this.cfg.maxRetries + 1);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let retryable = true;
      let retryAfter: string | null = null;
      let statusLabel = '';
      try {
        const res = await this.postOnce(payload);
        if (res.ok) {
          this.exportedSpans += batch.length;
          this.exportedBatches++;
          this.lastExportAt = Date.now();
          return;
        }
        retryable = isRetryableStatus(res.status);
        retryAfter = res.headers.get('retry-after');
        statusLabel = `HTTP ${res.status}`;
      } catch (err) {
        statusLabel = err instanceof Error ? err.message : String(err);
      }
      this.lastError = statusLabel;
      if (!retryable || attempt >= maxAttempts - 1) {
        this.failedBatches++;
        this.failedSpans += batch.length;
        this.deps.onError?.(`OTLP 批次导出放弃（${batch.length} 条）：${statusLabel}`);
        return;
      }
      this.retriedRequests++;
      const waitMs = this.retryDelayMs(retryAfter, attempt);
      await (this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(waitMs);
    }
  }

  metrics(): OtelExportMetrics {
    return {
      queueDepth: this.queue.length,
      exportedSpans: this.exportedSpans,
      exportedBatches: this.exportedBatches,
      failedBatches: this.failedBatches,
      failedSpans: this.failedSpans,
      droppedSpans: this.droppedSpans,
      retriedRequests: this.retriedRequests,
      sending: this.sending,
      lastError: this.lastError,
      lastExportAt: this.lastExportAt,
    };
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
    this.closed = true;
    this.queue = [];
  }
}
