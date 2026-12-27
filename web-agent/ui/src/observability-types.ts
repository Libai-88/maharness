// ui/src/observability-types.ts —— 设置「观测与成本」面板共享响应类型（对应 /api/tool-ops/* 与 /api/observability/*）。
export interface ToolProfileItem {
  name: string;
  pluginId?: string;
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  failureRatePct: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  lastCalledAt?: number;
  lastError?: string;
  disabled: boolean;
}

export interface OtelConfigView {
  enabled: boolean;
  endpoint: string;
  serviceName: string;
  headers: Record<string, string>;
  sampling: 'off' | 'always_on' | 'always_off' | 'parentbased_traceidratio';
  samplingRatio: number;
  maxQueueSize: number;
  maxBatchSize: number;
  flushIntervalMs: number;
  timeoutMs: number;
  maxRetries: number;
}

export interface OtelStatusView {
  enabled?: boolean;
  queueDepth?: number;
  exportedSpans?: number;
  droppedSpans?: number;
  failedBatches?: number;
  retriedRequests?: number;
  sampledSpans?: number;
  receivedSpans?: number;
}

export interface CostBudgetView {
  ok: boolean;
  config: { monthlyLimitUsd: number; dailyLimitUsd: number; warnThresholdsPct: number[] };
  evaluation: {
    status: 'ok' | 'watch' | 'warning' | 'exceeded';
    monthCost: number;
    dayCost: number;
    monthLimitUsd: number;
    dayLimitUsd: number;
    monthPct: number;
    dayPct: number;
  };
  alerts: {
    id: string;
    kind: string;
    thresholdPct: number;
    severity: string;
    usedPct: number;
    usedUsd: number;
    limitUsd: number;
    triggeredAt: number;
  }[];
}

export interface CostAttributionItem {
  key: string;
  runs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  sharePct: number;
}

export interface CacheDiagnosisView {
  ok: boolean;
  diagnosis: {
    totalEvents: number;
    avoidableEvents: number;
    avoidablePct: number;
    topReason: string | null;
    summary: string;
    buckets: {
      reason: string;
      label: string;
      actionability: string;
      count: number;
      sharePct: number;
      estimatedUncachedTokens: number;
      advice: string;
    }[];
  };
}

export interface PluginOpsView {
  ok: boolean;
  policy: { autoRestart: boolean; maxRestarts: number; windowMs: number; backoffMs: number; autoDisableOnCrashLoop: boolean };
  plugins: {
    pluginId: string;
    name: string;
    version: string;
    state: string;
    process: { pid: number | null; alive: boolean; rssBytes: number } | null;
    toolCalls: number;
    toolErrors: number;
    toolErrorRatePct: number;
    restartsInWindow: number;
    circuitOpen: boolean;
  }[];
}
