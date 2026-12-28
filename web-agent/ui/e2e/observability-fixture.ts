// ui/e2e/observability-fixture.ts —— 观测与成本面板共享 E2E 假数据（仅测试使用）。
export const OBS_OTEL_CFG = {
  enabled: true,
  endpoint: 'http://127.0.0.1:4318',
  serviceName: 'maharness-local',
  headers: { Authorization: '__MASKED__' },
  sampling: 'parentbased_traceidratio',
  samplingRatio: 0.5,
  maxQueueSize: 512,
  maxBatchSize: 100,
  flushIntervalMs: 2000,
  timeoutMs: 10000,
  maxRetries: 2,
};

const OBS_PROFILES = [
  {
    name: 'bash',
    pluginId: 'builtin-shell',
    calls: 12,
    okCalls: 10,
    errorCalls: 2,
    cancelledCalls: 0,
    failureRatePct: 16.7,
    avgMs: 120,
    p50Ms: 95,
    p95Ms: 320,
    maxMs: 410,
    tokensIn: 1200,
    tokensOut: 300,
    costUsd: 0.0123,
    disabled: false,
  },
  {
    name: 'read_file',
    pluginId: 'builtin-fs',
    calls: 30,
    okCalls: 30,
    errorCalls: 0,
    cancelledCalls: 0,
    failureRatePct: 0,
    avgMs: 8,
    p50Ms: 6,
    p95Ms: 15,
    maxMs: 20,
    tokensIn: 5000,
    tokensOut: 0,
    costUsd: 0.004,
    disabled: false,
  },
];

const GET_ROUTES: Record<string, () => unknown> = {
  '/api/tool-ops/profiles': () => ({ ok: true, profiles: OBS_PROFILES, disabled: [] }),
  '/api/observability/otel': () => ({
    ok: true,
    config: OBS_OTEL_CFG,
    status: { queueDepth: 3, exportedSpans: 128, droppedSpans: 0, failedBatches: 0, retriedRequests: 1, sampledSpans: 64 },
  }),
  '/api/observability/budget': () => budgetMock({}, 'GET'),
  '/api/observability/cost-attribution': attributionMock,
  '/api/observability/cache-diagnostics': cacheMock,
  '/api/observability/provider-rate-limits': () => ({
    ok: true,
    now: Date.now(),
    providers: [
      {
        providerId: 'magpie',
        rateLimitHits: 2,
        serverErrorHits: 1,
        backoffCount: 2,
        consecutiveBackoffs: 0,
        lastStatus: 429,
        lastBackoffMs: 1200,
        currentDelayMs: 0,
        lastHitAt: Date.now() - 5000,
        lastSuccessAt: Date.now() - 1000,
        lastError: '429 Too Many Requests',
        coolingDown: false,
        retryInMs: 0,
      },
    ],
  }),
  '/api/observability/subagent-costs': () => ({
    ok: true,
    totalCalls: 2,
    totalDurationMs: 5400,
    totalTokensIn: 3200,
    totalTokensOut: 640,
    totalCostUsd: 0.0123,
    groups: [
      {
        groupId: 'run:demo-run',
        calls: 2,
        durationMs: 5400,
        tokensIn: 3200,
        tokensOut: 640,
        costUsd: 0.0123,
        items: [
          {
            id: 'sub-abc12345',
            kind: 'subagent',
            parentRunId: 'demo-run',
            objective: '梳理模块依赖',
            model: 'group/never-stuck',
            startedAt: Date.now() - 6000,
            durationMs: 4200,
            tokensIn: 2400,
            tokensOut: 480,
            costUsd: 0.009,
            costStatus: 'reported',
            status: 'ok',
          },
          {
            id: 'ext-1',
            kind: 'external',
            parentRunId: 'demo-run',
            objective: '外部引擎代码审查',
            engineId: 'claude-code',
            startedAt: Date.now() - 2000,
            durationMs: 1200,
            tokensIn: 800,
            tokensOut: 160,
            costUsd: 0.0033,
            costStatus: 'reported',
            status: 'ok',
          },
        ],
      },
    ],
  }),
  '/api/observability/plugin-ops': pluginOpsMock,
};

function observabilityWrite(path: string, method: string, body: Record<string, unknown>): unknown {
  if (path === '/api/tool-ops/disabled' && method === 'PUT') return { ok: true, disabled: body.disabled ?? [] };
  if (path === '/api/observability/otel' && method === 'PUT') {
    return { ok: true, config: { ...OBS_OTEL_CFG, ...body }, status: { queueDepth: 0, exportedSpans: 128, droppedSpans: 0 } };
  }
  if (path === '/api/observability/otel/flush' && method === 'POST')
    return { ok: true, flushed: true, status: { queueDepth: 0, exportedSpans: 131, droppedSpans: 0 } };
  if (path === '/api/observability/budget' && method === 'PUT') return budgetMock(body, method);
  if (path === '/api/observability/budget/dismiss' && method === 'POST') return { ok: true, removed: true };
  return undefined;
}

export function observabilityMock(path: string, method: string, body: Record<string, unknown>): unknown {
  if (method === 'GET') return GET_ROUTES[path]?.();
  const common = observabilityWrite(path, method, body);
  if (common !== undefined) return common;
  if (path === '/api/observability/plugin-ops/policy' && method === 'PUT') {
    return { ...pluginOpsMock(), policy: { ...pluginOpsPolicy(), ...(body.policy as object) } };
  }
  if ((path.endsWith('/restart') || path.endsWith('/resume')) && method === 'POST') return { ok: true };
  return undefined;
}

function budgetMock(body: Record<string, unknown>, method: string) {
  const cfg =
    method === 'PUT'
      ? {
          monthlyLimitUsd: Number(body.monthlyLimitUsd ?? 10),
          dailyLimitUsd: Number(body.dailyLimitUsd ?? 0),
          warnThresholdsPct: [50, 80, 100],
        }
      : { monthlyLimitUsd: 10, dailyLimitUsd: 5, warnThresholdsPct: [50, 80, 100] };
  return {
    ok: true,
    config: cfg,
    evaluation: {
      status: 'warning',
      monthCost: 8.42,
      dayCost: 2.1,
      monthLimitUsd: cfg.monthlyLimitUsd || 10,
      dayLimitUsd: cfg.dailyLimitUsd || 5,
      monthPct: 84,
      dayPct: 42,
    },
    alerts: [
      {
        id: 'al1',
        kind: 'monthly',
        thresholdPct: 80,
        severity: 'warning',
        usedPct: 84,
        usedUsd: 8.42,
        limitUsd: 10,
        triggeredAt: Date.now(),
      },
    ],
  };
}

function attributionMock() {
  return {
    ok: true,
    groupBy: 'model',
    rows: [
      { key: 'group/never-stuck', runs: 18, tokensIn: 42000, tokensOut: 6000, costUsd: 5.2, sharePct: 61.7 },
      { key: 'deepseek-chat', runs: 12, tokensIn: 15000, tokensOut: 3000, costUsd: 3.22, sharePct: 38.3 },
    ],
  };
}

function cacheMock() {
  return {
    ok: true,
    diagnosis: {
      totalEvents: 6,
      avoidableEvents: 4,
      avoidablePct: 66.7,
      topReason: 'tools-changed',
      summary: '工具列表热变更导致 4 次前缀缓存击穿，建议稳定工具集合或合并工具开关调整。',
      buckets: [
        {
          reason: 'tools-changed',
          label: '工具定义变更',
          actionability: 'avoidable',
          count: 4,
          sharePct: 66.7,
          estimatedUncachedTokens: 3200,
          advice: '避免每轮动态增删工具',
        },
      ],
    },
  };
}

function pluginOpsPolicy() {
  return { autoRestart: true, maxRestarts: 3, windowMs: 60_000, backoffMs: 2000, autoDisableOnCrashLoop: true };
}

function pluginOpsMock() {
  return {
    ok: true,
    policy: pluginOpsPolicy(),
    plugins: [
      {
        pluginId: 'demo-agent',
        name: '演示插件',
        version: '1.2.0',
        state: 'started',
        process: { pid: 4321, alive: true, rssBytes: 48_000_000 },
        toolCalls: 9,
        toolErrors: 1,
        toolErrorRatePct: 11.1,
        restartsInWindow: 0,
        circuitOpen: false,
      },
    ],
  };
}
