/**
 * core/otel/index.ts —— 生产级 OTLP/HTTP trace 导出与运行时可热重载服务（service:otel-runtime）。
 *
 * config.json（otel.*）：
 *   enabled, endpoint, serviceName, headers,
 *   sampling (off | always_on | always_off | parentbased_traceidratio), samplingRatio (0–1),
 *   maxQueueSize, maxBatchSize, flushIntervalMs, timeoutMs, maxRetries
 */
import type { Plugin, TraceStep } from '../../kernel/plugin-api';
import { OtelBatchExporter, type OtelExportMetrics } from './exporter';
import { normalizeOtelSampling, type OtelSamplingMode, shouldSampleSpan } from './sampler';
import { spanTraceIdOf, stepToOtlpSpan, toOtlpPayload } from './payload';

export { stepToOtlpSpan, toOtlpPayload };

export interface ResolvedOtelConfig {
  enabled: boolean;
  endpoint: string;
  serviceName: string;
  headers: Record<string, string>;
  sampling: OtelSamplingMode;
  samplingRatio: number;
  maxQueueSize: number;
  maxBatchSize: number;
  flushIntervalMs: number;
  timeoutMs: number;
  maxRetries: number;
}

export interface OtelRuntimeStatus {
  enabled: boolean;
  exporting: boolean;
  endpoint: string;
  tracesUrl: string;
  serviceName: string;
  sampling: OtelSamplingMode;
  samplingRatio: number;
  headersKeys: string[];
  configUpdatedAt: number;
  receivedSpans: number;
  sampledSpans: number;
  exporter: OtelExportMetrics | null;
}

export interface OtelRuntimeService {
  status(): OtelRuntimeStatus;
  config(): ResolvedOtelConfig;
  applyConfig(input: unknown): OtelRuntimeStatus;
  flush(): Promise<void>;
}

const intInRange = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

function mergeHeaders(raw: unknown, prev?: Record<string, string>): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...(prev ?? {}) };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k.trim() || typeof v !== 'string') continue;
    out[k.trim()] = v.startsWith('__MASKED__') ? (prev?.[k] ?? v) : v;
  }
  return out;
}

/** 清洗外部输入为合法 OTLP 配置；headers 值为 __MASKED__ 前缀时保留旧值（凭据掩码回传不丢真值）。 */
function pickDefined(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input as Record<string, unknown>).filter(([, v]) => v !== undefined));
}

export function sanitizeOtelConfig(input: unknown, prev?: ResolvedOtelConfig): ResolvedOtelConfig {
  const defaults: ResolvedOtelConfig = {
    enabled: false,
    endpoint: '',
    serviceName: 'maharness',
    headers: {},
    sampling: 'parentbased_traceidratio',
    samplingRatio: 1,
    maxQueueSize: 512,
    maxBatchSize: 100,
    flushIntervalMs: 2_000,
    timeoutMs: 10_000,
    maxRetries: 2,
  };
  const merged = { ...defaults, ...pickDefined(prev ?? {}), ...pickDefined(input) };
  const sampling = normalizeOtelSampling(merged.sampling, merged.samplingRatio);
  const endpoint = String(merged.endpoint ?? '').trim();
  if (endpoint && !/^https?:\/\/[^\s]+$/i.test(endpoint)) throw new Error('OTLP endpoint 必须是合法的 http:// 或 https:// 地址');
  return {
    enabled: merged.enabled === true,
    endpoint,
    serviceName: typeof merged.serviceName === 'string' && merged.serviceName.trim() ? merged.serviceName.trim() : 'maharness',
    headers: mergeHeaders(input && typeof input === 'object' ? (input as Record<string, unknown>).headers : undefined, prev?.headers),
    sampling: sampling.mode,
    samplingRatio: sampling.ratio,
    maxQueueSize: intInRange(merged.maxQueueSize, 512, 16, 10_000),
    maxBatchSize: intInRange(merged.maxBatchSize, 100, 1, 500),
    flushIntervalMs: intInRange(merged.flushIntervalMs, 2_000, 500, 60_000),
    timeoutMs: intInRange(merged.timeoutMs, 10_000, 500, 120_000),
    maxRetries: intInRange(merged.maxRetries, 2, 0, 5),
  };
}

function transportSignature(cfg: ResolvedOtelConfig): string {
  return JSON.stringify([
    cfg.enabled,
    cfg.endpoint,
    cfg.headers,
    cfg.serviceName,
    cfg.maxQueueSize,
    cfg.maxBatchSize,
    cfg.flushIntervalMs,
    cfg.timeoutMs,
    cfg.maxRetries,
  ]);
}

type ExporterDeps = ConstructorParameters<typeof OtelBatchExporter>[1];

export class OtelRuntime {
  private cfg: ResolvedOtelConfig;
  private exporter: OtelBatchExporter | null = null;
  private signature = '';
  private configUpdatedAt = Date.now();
  private receivedSpans = 0;
  private sampledSpans = 0;

  constructor(
    private readonly logger: { info: (m: string) => void; warn: (m: string) => void },
    initial: ResolvedOtelConfig,
    private readonly deps: ExporterDeps = {},
  ) {
    this.cfg = initial;
    this.rebuildIfNeeded();
  }

  private rebuildIfNeeded(): void {
    const sig = transportSignature(this.cfg);
    if (sig === this.signature) return;
    this.signature = sig;
    const old = this.exporter;
    this.exporter = null;
    if (old) void old.close();
    if (!this.cfg.enabled || !this.cfg.endpoint) return;
    this.exporter = new OtelBatchExporter(
      {
        endpoint: this.cfg.endpoint,
        serviceName: this.cfg.serviceName,
        headers: this.cfg.headers,
        maxQueueSize: this.cfg.maxQueueSize,
        maxBatchSize: this.cfg.maxBatchSize,
        flushIntervalMs: this.cfg.flushIntervalMs,
        timeoutMs: this.cfg.timeoutMs,
        maxRetries: this.cfg.maxRetries,
        retryBaseMs: 500,
      },
      { ...this.deps, onError: (msg) => this.logger.warn(msg) },
    );
    this.logger.info(
      `OTLP 导出已启用：${this.exporter.url}（service=${this.cfg.serviceName}, sampling=${this.cfg.sampling}:${this.cfg.samplingRatio}）`,
    );
  }

  applyConfig(input: unknown): OtelRuntimeStatus {
    this.cfg = sanitizeOtelConfig(input, this.cfg);
    this.configUpdatedAt = Date.now();
    this.rebuildIfNeeded();
    return this.metrics();
  }

  currentConfig(): ResolvedOtelConfig {
    return { ...this.cfg, headers: { ...this.cfg.headers } };
  }

  ingest(step: TraceStep): void {
    if (step.status === 'running') return;
    this.receivedSpans++;
    if (!this.exporter) return;
    if (!shouldSampleSpan(spanTraceIdOf(step.traceId), { mode: this.cfg.sampling, ratio: this.cfg.samplingRatio })) return;
    if (this.exporter.push(step)) this.sampledSpans++;
  }

  flush(): Promise<void> {
    return this.exporter ? this.exporter.flush() : Promise.resolve();
  }

  metrics(): OtelRuntimeStatus {
    return {
      enabled: this.cfg.enabled,
      exporting: !!this.exporter,
      endpoint: this.cfg.endpoint,
      tracesUrl: this.exporter?.url ?? '',
      serviceName: this.cfg.serviceName,
      sampling: this.cfg.sampling,
      samplingRatio: this.cfg.samplingRatio,
      headersKeys: Object.keys(this.cfg.headers),
      configUpdatedAt: this.configUpdatedAt,
      receivedSpans: this.receivedSpans,
      sampledSpans: this.sampledSpans,
      exporter: this.exporter ? this.exporter.metrics() : null,
    };
  }

  async dispose(): Promise<void> {
    const exp = this.exporter;
    this.exporter = null;
    this.signature = '';
    if (exp) await exp.close();
  }
}

function readInitialConfig(get: <T>(key: string, def: T) => T): ResolvedOtelConfig {
  return sanitizeOtelConfig({
    enabled: get<boolean>('otel.enabled', false),
    endpoint: get<string>('otel.endpoint', process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? ''),
    serviceName: get<string>('otel.serviceName', 'maharness'),
    headers: get<Record<string, string>>('otel.headers', {}),
    sampling: get<string>('otel.sampling', 'parentbased_traceidratio'),
    samplingRatio: get<number>('otel.samplingRatio', 1),
    maxQueueSize: get<number>('otel.maxQueueSize', 512),
    maxBatchSize: get<number>('otel.maxBatchSize', 100),
    flushIntervalMs: get<number>('otel.flushIntervalMs', 2_000),
    timeoutMs: get<number>('otel.timeoutMs', 10_000),
    maxRetries: get<number>('otel.maxRetries', 2),
  });
}

export default {
  id: 'otel',
  name: 'OTLP 追踪导出',
  version: '0.7.0',
  onLoad(ctx) {
    const runtime = new OtelRuntime(
      ctx.logger,
      readInitialConfig((k, d) => ctx.config.get(k, d)),
    );
    const service: OtelRuntimeService = {
      status: () => runtime.metrics(),
      config: () => runtime.currentConfig(),
      applyConfig: (input) => runtime.applyConfig(input),
      flush: () => runtime.flush(),
    };
    ctx.provide('service:otel-runtime', service);
    ctx.on('trace.step', (event) => {
      const step = (event as { data?: TraceStep }).data;
      if (step) runtime.ingest(step);
    });
    ctx.resources?.defer(() => runtime.dispose());
  },
} satisfies Plugin;
