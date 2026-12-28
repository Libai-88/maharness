/**
 * 成本与可观测性管理 REST API：
 * - OTLP/OTel 运行配置热更新（端点/采样模式与比例/批队列参数），headers 脱敏下发与 `__MASKED__` 原样回填，手动 flush。
 * - 月度/日度成本预算阈值与告警去重持久化、告警忽略、按天/模型/供应商/会话归因导出（JSON 或 RFC 4180 CSV）。
 * - 缓存失效原因细粒度诊断（8 类真实 cacheChangeReason + unknown 桶与可执行建议）。
 * - 插件子进程资源/错误率监控、崩溃重启窗口/退避/熔断/自动禁用策略与手动重启/恢复。
 */
import type { Express, Request, Response } from 'express';
import { DEFAULT_TENANT, type RouteDeps } from './shared';
import { auditSecurityAction } from '../http/audit-actions';
import { buildCostAttribution, CostBudgetStore, costAttributionCsv, type CostGroupBy } from '../observability/cost-budget';
import { diagnoseCacheInvalidation } from '../observability/cache-diagnostics';
import { PluginOpsSupervisor } from '../observability/plugin-ops';
import { providerRateLimitSnapshot } from '../host/adapters/chat';
import { subagentCostSnapshot } from '../host/adapters/chat';
import { snapshotCancellations } from '../cancel-observability';

interface OtelConfigShape {
  enabled: boolean;
  endpoint: string;
  serviceName: string;
  headers: Record<string, string>;
  [key: string]: unknown;
}

interface OtelServiceLike {
  status(): Record<string, unknown>;
  config(): OtelConfigShape;
  applyConfig(input: unknown): Record<string, unknown>;
  flush(): Promise<void>;
}

const budgetStores = new Map<string, CostBudgetStore>();
const supervisors = new WeakMap<object, PluginOpsSupervisor>();
const GROUP_BYS = new Set<string>(['day', 'model', 'provider', 'session']);

function getOtelService(deps: RouteDeps): OtelServiceLike | undefined {
  return deps.kernel.plugins.resolveService('service:otel-runtime') as OtelServiceLike | undefined;
}

function maskHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(headers ?? {}).map((key) => [key, '__MASKED__']));
}

function otelFlatEntries(cfg: OtelConfigShape): [string, unknown][] {
  const keys = [
    'enabled',
    'endpoint',
    'serviceName',
    'headers',
    'sampling',
    'samplingRatio',
    'maxQueueSize',
    'maxBatchSize',
    'flushIntervalMs',
    'timeoutMs',
    'maxRetries',
  ];
  return keys.map((key) => [`otel.${key}`, cfg[key]] as [string, unknown]);
}

function getBudgetStore(deps: RouteDeps): CostBudgetStore {
  const dir = deps.kernel.paths.data;
  let store = budgetStores.get(dir);
  if (!store) {
    store = CostBudgetStore.forDataDir(dir);
    budgetStores.set(dir, store);
  }
  return store;
}

function budgetRuns(deps: RouteDeps) {
  return deps.store.runs.list(DEFAULT_TENANT).map((r) => ({
    createdAt: r.createdAt,
    cost: r.cost ?? 0,
    tokensIn: r.tokensIn ?? 0,
    tokensOut: r.tokensOut ?? 0,
    model: r.model ?? '',
    providerId: r.providerId ?? '',
    sessionId: r.sessionId ?? '',
  }));
}

function getSupervisor(deps: RouteDeps): PluginOpsSupervisor {
  const key = deps.kernel as object;
  let sup = supervisors.get(key);
  if (!sup) {
    const { kernel, store } = deps;
    sup = new PluginOpsSupervisor({
      bus: { on: (p, fn) => kernel.bus.on(p, fn as never) },
      plugins: kernel.plugins,
      trace: { query: (id, filter) => kernel.trace.query(id, filter) },
      getConfig: (k, d) => kernel.config.get(k, d),
      persist: (entries) => kernel.config.setPersistentBatch(entries),
      audit: (action, pluginId, detail) => auditSecurityAction(store, { capability: action, object: pluginId, reason: detail }),
    });
    supervisors.set(key, sup);
  }
  return sup;
}

export function registerObservabilityRoutes(app: Express, deps: RouteDeps): void {
  registerOtelRoutes(app, deps);
  registerBudgetRoutes(app, deps);
  registerCacheDiagnosticRoutes(app, deps);
  registerPluginOpsRoutes(app, deps);
  app.get('/api/observability/subagent-costs', (_req, res) => {
    res.json({ ok: true, ...subagentCostSnapshot() });
  });
}

function registerOtelRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/observability/otel', (_req, res) => {
    const svc = getOtelService(deps);
    if (!svc) {
      res.status(503).json({ error: 'OTel 运行时插件未加载', code: 'OTEL_SERVICE_UNAVAILABLE' });
      return;
    }
    const cfg = svc.config();
    res.json({ ok: true, status: svc.status(), config: { ...cfg, headers: maskHeaders(cfg.headers) } });
  });

  app.put('/api/observability/otel', (req, res) => {
    const svc = getOtelService(deps);
    if (!svc) {
      res.status(503).json({ error: 'OTel 运行时插件未加载', code: 'OTEL_SERVICE_UNAVAILABLE' });
      return;
    }
    try {
      svc.applyConfig(req.body ?? {});
      const next = svc.config();
      if (!deps.kernel.config.setPersistentBatch(otelFlatEntries(next))) {
        res.status(409).json({ error: 'OTel 配置持久化失败', code: 'CONFIG_PERSIST_FAILED' });
        return;
      }
      auditSecurityAction(deps.store, {
        capability: 'otel.config.update',
        object: 'otel-runtime',
        reason: `enabled=${next.enabled}, sampling=${String(next.sampling)}:${String(next.samplingRatio)}`,
      });
      res.json({ ok: true, status: svc.status(), config: { ...next, headers: maskHeaders(next.headers) } });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error), code: 'OTEL_CONFIG_INVALID' });
    }
  });

  app.post('/api/observability/otel/flush', async (_req, res) => {
    const svc = getOtelService(deps);
    if (!svc) {
      res.status(503).json({ error: 'OTel 运行时插件未加载', code: 'OTEL_SERVICE_UNAVAILABLE' });
      return;
    }
    await svc.flush();
    res.json({ ok: true });
  });
}

function registerBudgetRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/observability/budget', (_req, res) => {
    const store = getBudgetStore(deps);
    const { evaluation, alerts } = store.syncAlerts(budgetRuns(deps));
    res.json({ ok: true, config: store.getConfig(), evaluation, alerts });
  });

  app.put('/api/observability/budget', (req, res) => {
    const store = getBudgetStore(deps);
    const config = store.saveConfig(req.body?.config ?? req.body);
    auditSecurityAction(deps.store, {
      capability: 'cost.budget.update',
      object: 'cost-budget',
      reason: `monthly=$${config.monthlyLimitUsd}, daily=$${config.dailyLimitUsd}`,
    });
    const { evaluation, alerts } = store.syncAlerts(budgetRuns(deps));
    res.json({ ok: true, config, evaluation, alerts });
  });

  app.post('/api/observability/budget/dismiss', (req, res) => {
    const removed = getBudgetStore(deps).dismiss(String(req.body?.id ?? ''));
    res.json({ ok: true, removed });
  });

  app.get('/api/observability/cost-attribution', (req: Request, res: Response) => {
    const groupBy = String(req.query.groupBy ?? 'model');
    if (!GROUP_BYS.has(groupBy)) {
      res.status(400).json({ error: `不支持的归因维度 ${groupBy}（可选 day/model/provider/session）`, code: 'INVALID_GROUP_BY' });
      return;
    }
    const from = req.query.from !== undefined && req.query.from !== '' ? Number(req.query.from) : undefined;
    const to = req.query.to !== undefined && req.query.to !== '' ? Number(req.query.to) : undefined;
    const rows = buildCostAttribution(budgetRuns(deps), groupBy as CostGroupBy, from, to);
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="cost-attribution-${groupBy}.csv"`);
      res.send(costAttributionCsv(rows, groupBy as CostGroupBy));
      return;
    }
    res.json({ ok: true, groupBy, rows });
  });
}

function registerCacheDiagnosticRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/observability/provider-rate-limits', (_req, res) => {
    const now = Date.now();
    res.json({ ok: true, now, providers: providerRateLimitSnapshot(now) });
  });
  app.get('/api/observability/cancellations', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    res.json({ ok: true, ...snapshotCancellations(limit) });
  });
  app.get('/api/observability/cache-diagnostics', (_req, res) => {
    const steps = deps.kernel.trace.query(undefined, { type: 'llm_call', limit: 2000 });
    res.json({ ok: true, sampleSize: steps.length, diagnosis: diagnoseCacheInvalidation(steps) });
  });
}

function registerPluginOpsRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/observability/plugin-ops', (_req, res) => {
    const snap = getSupervisor(deps).snapshot();
    res.json({ ok: true, ...snap });
  });

  app.put('/api/observability/plugin-ops/policy', (req, res) => {
    const policy = getSupervisor(deps).updatePolicy(req.body?.policy ?? req.body);
    auditSecurityAction(deps.store, {
      capability: 'plugin.restart_policy.update',
      object: 'plugin-ops',
      reason: `autoRestart=${policy.autoRestart}, maxRestarts=${policy.maxRestarts}/${policy.windowMs}ms`,
    });
    res.json({ ok: true, policy });
  });

  app.post('/api/observability/plugin-ops/:id/restart', async (req, res) => {
    try {
      await getSupervisor(deps).restartNow(String(req.params.id ?? ''));
      res.json({ ok: true });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error), code: 'PLUGIN_RESTART_FAILED' });
    }
  });

  app.post('/api/observability/plugin-ops/:id/resume', async (req, res) => {
    try {
      await getSupervisor(deps).resume(String(req.params.id ?? ''));
      res.json({ ok: true });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error), code: 'PLUGIN_RESUME_FAILED' });
    }
  });
}
