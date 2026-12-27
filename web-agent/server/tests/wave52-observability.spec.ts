/**
 * Wave 5.2 工具治理 / 成本预算与归因 / 缓存诊断 / 插件重启监督与 REST 权限测试。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import express from 'express';
import {
  evaluateCostBudget,
  sanitizeCostBudgetConfig,
  CostBudgetStore,
  buildCostAttribution,
  costAttributionCsv,
} from '../observability/cost-budget';
import { diagnoseCacheInvalidation } from '../observability/cache-diagnostics';
import { PluginOpsSupervisor, type PluginOpsPorts } from '../observability/plugin-ops';
import { computeToolProfiles, filterEnabledTools, normalizeDisabledTools, setDisabledTools } from '../host/adapters/chat';
import { registerToolOpsRoutes } from '../routes/tool-ops';
import { registerObservabilityRoutes } from '../routes/observability';
import { registerApiAuthorization } from '../http/authorization';
import type { RouteDeps } from '../routes/shared';
import { OtelRuntime, sanitizeOtelConfig } from '../../core/otel';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('工具画像与全局启停门控', () => {
  test('保护工具不可禁用；画像聚合 p95/失败率/成本与目录零调用工具', () => {
    try {
      assert.deepEqual(normalizeDisabledTools(['bash', 'recall_tool_result', '', 42, 'bash']), ['bash']);
      setDisabledTools(['bash']);
      assert.deepEqual(filterEnabledTools([{ name: 'bash' }, { name: 'read_file' }]), [{ name: 'read_file' }]);
      const steps = [
        { name: 'bash', status: 'done', ts: 100, durationMs: 10, tokensIn: 5, cost: 0.001 },
        { name: 'bash', status: 'error', ts: 200, durationMs: 50, error: 'exit 1', tokensIn: 5, cost: 0.002 },
      ];
      const profiles = computeToolProfiles(steps, [{ name: 'bash', pluginId: 'shell' }, { name: 'idle_tool' }]);
      const bash = profiles.find((p) => p.name === 'bash')!;
      assert.equal(bash.calls, 2);
      assert.equal(bash.failureRatePct, 50);
      assert.equal(bash.p95Ms, 50);
      assert.equal(bash.disabled, true);
      const idle = profiles.find((p) => p.name === 'idle_tool')!;
      assert.equal(idle.calls, 0);
      assert.equal(idle.disabled, false);
    } finally {
      setDisabledTools([]);
    }
  });
});

describe('成本预算告警去重、归因导出与缓存失效诊断', () => {
  test('阈值状态分档、同周期告警只触发一次且忽略后不复活，CSV 防公式注入', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-budget-'));
    const now = new Date(2026, 11, 28, 12, 0).getTime();
    try {
      const store = CostBudgetStore.forDataDir(dir);
      store.saveConfig({ monthlyLimitUsd: 10, dailyLimitUsd: 0, warnThresholdsPct: [50, 80, 100] });
      const runs = [{ createdAt: now - 3600_000, cost: 8.5, model: '=cmd|calc' }];
      const first = store.syncAlerts(runs, now);
      assert.equal(first.evaluation.status, 'warning');
      assert.equal(evaluateCostBudget(runs, sanitizeCostBudgetConfig({ monthlyLimitUsd: 8 }), now).status, 'exceeded');
      assert.equal(first.added, 2, '50% 与 80% 两个阈值各触发一次告警');
      const second = store.syncAlerts(runs, now + 1000);
      assert.equal(second.added, 0, '同周期同阈值去重不重复轰炸');
      assert.equal(store.dismiss(first.alerts[0].id), true);
      store.syncAlerts(runs, now + 2000);
      assert.equal(store.syncAlerts(runs, now + 3000).alerts.length, 1, '手动忽略的告警不重新生成');
      const rows = buildCostAttribution(runs, 'model');
      const csv = costAttributionCsv(rows, 'model');
      assert.ok(csv.startsWith('\uFEFF'), 'CSV 带 UTF-8 BOM 方便 Excel 打开');
      assert.ok(csv.includes("'=cmd|calc"), '公式前缀加单引号防注入');
      const reload = CostBudgetStore.forDataDir(dir);
      assert.equal(reload.getConfig().monthlyLimitUsd, 10, '配置落盘重启后仍在');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('缓存诊断区分可避免失效与结构性/首轮写入并给出占比', () => {
    const d = diagnoseCacheInvalidation([
      { ts: 1, cacheChangeReason: 'tools-changed', tokensIn: 1000, tokensCached: 0 },
      { ts: 2, cacheChangeReason: 'system-changed', tokensIn: 800, tokensCached: 0 },
      { ts: 3, cacheChangeReason: 'compaction', tokensIn: 500, tokensCached: 0 },
      { ts: 4, cacheChangeReason: 'initial', tokensIn: 200, tokensCached: 0 },
    ]);
    assert.equal(d.totalEvents, 4);
    assert.equal(d.avoidableEvents, 2);
    assert.ok(d.topReason, '返回占比最高的失效原因桶');
  });
});

function makeSupervisorPorts(over: Partial<PluginOpsPorts> = {}) {
  const listeners = new Map<string, ((ev: unknown) => void)[]>();
  const calls = { reload: [] as string[], disable: [] as string[], enable: [] as string[], audit: [] as string[] };
  const ports: PluginOpsPorts = {
    bus: {
      on: (p, fn) => {
        const arr = listeners.get(p) ?? [];
        arr.push(fn);
        listeners.set(p, arr);
        return () =>
          listeners.set(
            p,
            arr.filter((f) => f !== fn),
          );
      },
    },
    plugins: {
      list: () => [{ manifest: { id: 'demo', version: '1.0.0' }, state: 'started' }],
      processMetrics: () => [{ pluginId: 'demo', pid: 123, alive: true, usage: { rss: 50_000_000, heapUsed: 20_000_000 } }],
      reload: async (id) => {
        calls.reload.push(id);
      },
      enable: (id) => {
        calls.enable.push(id);
      },
      disable: (id) => {
        calls.disable.push(id);
      },
    },
    trace: { query: () => [{ pluginId: 'demo', type: 'tool_call', status: 'error', durationMs: 100 }] },
    getConfig: (_k, d) => d,
    persist: () => true,
    audit: (a) => calls.audit.push(a),
    ...over,
  };
  const emitExit = (data: unknown) => {
    for (const fn of listeners.get('plugin.process.exit') ?? []) fn({ data });
  };
  return { ports, calls, emitExit, listenerCount: () => (listeners.get('plugin.process.exit') ?? []).length };
}

describe('插件进程崩溃重启策略与熔断面板', () => {
  test('主动停机不拉起；异常退出按退避重启；超窗口预算熔断并自动禁用；手动恢复复位；dispose 清干净', async () => {
    const { ports, calls, emitExit, listenerCount } = makeSupervisorPorts();
    const sup = new PluginOpsSupervisor({
      ...ports,
      getConfig: () => ({ autoRestart: true, maxRestarts: 2, windowMs: 60_000, backoffMs: 200, autoDisableOnCrashLoop: true }),
    });
    try {
      emitExit({ pluginId: 'demo', code: 0, signal: null, at: Date.now(), intentional: true });
      await sleep(260);
      assert.deepEqual(calls.reload, [], '主动停机（如手动停用）不触发自动拉起');

      emitExit({ pluginId: 'demo', code: 1, signal: null, at: Date.now(), intentional: false });
      await sleep(280);
      assert.deepEqual(calls.reload, ['demo'], '异常退出退避后自动 reload');

      emitExit({ pluginId: 'demo', code: 1, signal: null, at: Date.now(), intentional: false });
      emitExit({ pluginId: 'demo', code: 1, signal: null, at: Date.now(), intentional: false });
      await sleep(280);
      assert.deepEqual(calls.disable, ['demo'], '窗口内第 3 次崩溃触发熔断并自动禁用');
      assert.equal(sup.snapshot().plugins[0].circuitOpen, true);
      assert.ok(sup.snapshot().plugins[0].toolErrorRatePct === 100);

      await sup.resume('demo');
      assert.deepEqual(calls.enable, ['demo']);
      assert.equal(sup.snapshot().plugins[0].circuitOpen, false);
      assert.equal(sup.snapshot().plugins[0].process?.rssBytes, 50_000_000);
      assert.equal(listenerCount(), 1);
    } finally {
      sup.dispose();
    }
    assert.equal(listenerCount(), 0, 'dispose 后总线订阅完全退订');
    emitExit({ pluginId: 'demo', code: 1, signal: null, at: Date.now(), intentional: false });
    await sleep(250);
    assert.equal(calls.reload.length, 2, 'dispose 后不再调度新的重启');
  });
});

describe('Wave 5.2 REST 路由与 admin 权限守卫', () => {
  test('工具禁用/画像、OTel 脱敏热更新与持久化、预算/归因 CSV、缓存诊断、插件运维全链路闭环', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-obs-rest-'));
    const cfgStore: Record<string, unknown> = {};
    const persistCalls: string[][] = [];
    const reloaded: string[] = [];
    let flushed = 0;
    const otelRt = new OtelRuntime(
      { info: () => {}, warn: () => {} },
      sanitizeOtelConfig({ enabled: false, headers: { 'x-api-key': 'secret-raw' } }),
      { fetchImpl: (async () => new Response('{}')) as typeof fetch },
    );
    const otelService = {
      status: () => otelRt.metrics() as unknown as Record<string, unknown>,
      config: () => otelRt.currentConfig(),
      applyConfig: (input: unknown) => otelRt.applyConfig(input) as unknown as Record<string, unknown>,
      flush: async () => {
        flushed++;
        await otelRt.flush();
      },
    };
    const now = Date.now();
    const toolSteps = [
      { traceId: 't1', id: 's1', type: 'tool_call', name: 'bash', status: 'done', ts: now, durationMs: 30, turn: 1 },
      { traceId: 't1', id: 's2', type: 'tool_call', name: 'bash', status: 'error', ts: now, durationMs: 70, error: 'bad', turn: 1 },
      {
        traceId: 't1',
        id: 's3',
        type: 'llm_call',
        name: 'llm',
        status: 'done',
        ts: now,
        cacheChangeReason: 'tools-changed',
        tokensIn: 500,
        turn: 1,
      },
    ];
    const fakeBusListeners: Record<string, unknown> = {};
    const kernel = {
      paths: { data: dir },
      bus: {
        on: (name: string, fn: unknown) => {
          fakeBusListeners[name] = fn;
          return () => {
            delete fakeBusListeners[name];
          };
        },
      },
      config: {
        get: (k: string, d: unknown) => (k in cfgStore ? cfgStore[k] : d),
        setPersistentBatch: (entries: [string, unknown][]) => {
          for (const [k, v] of entries) cfgStore[k] = v;
          persistCalls.push(entries.map(([k]) => k));
          return true;
        },
      },
      trace: { query: (_id?: string, filter?: { type?: string }) => toolSteps.filter((s) => !filter?.type || s.type === filter.type) },
      plugins: {
        resolveService: (id: string) => (id === 'service:otel-runtime' ? otelService : undefined),
        toolCatalog: () => [{ pluginId: 'builtin', tool: { name: 'bash' }, shadowedBy: undefined }],
        list: () => [{ manifest: { id: 'demo' }, state: 'started' }],
        processMetrics: () => [],
        reload: async (id: string) => {
          reloaded.push(id);
        },
        enable: () => {},
        disable: () => {},
      },
    };
    const store = {
      appendAuthorizationAudit: () => undefined,
      runs: {
        list: () => [
          { id: 'r1', createdAt: now - 1000, cost: 3.5, model: 'gpt-x', providerId: 'p1', sessionId: 's1', tokensIn: 10, tokensOut: 5 },
          { id: 'r2', createdAt: now - 500, cost: 6, model: 'claude-x', providerId: 'p2', sessionId: 's2', tokensIn: 20, tokensOut: 8 },
        ],
      },
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { apiRole?: string }).apiRole = (req.headers['x-role'] as string | undefined) ?? 'admin';
      next();
    });
    registerApiAuthorization(app);
    const deps = { kernel, store } as unknown as RouteDeps;
    registerToolOpsRoutes(app, deps);
    registerObservabilityRoutes(app, deps);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      assert.equal((await fetch(`${base}/api/tool-ops/profiles`, { headers: { 'x-role': 'viewer' } })).status, 403);
      assert.equal((await fetch(`${base}/api/observability/budget`, { headers: { 'x-role': 'member' } })).status, 403);

      const putDis = (await (
        await fetch(`${base}/api/tool-ops/disabled`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ disabled: ['bash', 'recall_tool_result'] }),
        })
      ).json()) as Record<string, unknown>;
      assert.deepEqual(putDis.disabled, ['bash']);
      assert.deepEqual(cfgStore['tools.disabled'], ['bash']);
      const prof = (await (await fetch(`${base}/api/tool-ops/profiles`)).json()) as { profiles: { name: string; disabled: boolean }[] };
      assert.equal(prof.profiles.find((p) => p.name === 'bash')?.disabled, true);
      await fetch(`${base}/api/tool-ops/disabled`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: '{"disabled":[]}',
      });

      const putOtel = (await (
        await fetch(`${base}/api/observability/otel`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: false, sampling: 'always_off', headers: { 'x-api-key': '__MASKED__' } }),
        })
      ).json()) as { config: { sampling: string; headers: Record<string, string> } };
      assert.equal(putOtel.config.sampling, 'always_off');
      assert.equal(putOtel.config.headers['x-api-key'], '__MASKED__');
      assert.ok(
        persistCalls.some((keys) => keys.includes('otel.sampling')),
        'OTel 扁平键持久化写入 config',
      );
      await fetch(`${base}/api/observability/otel/flush`, { method: 'POST' });
      assert.equal(flushed, 1);

      const b1 = (await (await fetch(`${base}/api/observability/budget`)).json()) as { evaluation: { monthCost: number } };
      assert.equal(b1.evaluation.monthCost, 9.5);
      await fetch(`${base}/api/observability/budget`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: '{"monthlyLimitUsd":10}',
      });
      const b2 = (await (await fetch(`${base}/api/observability/budget`)).json()) as {
        evaluation: { status: string };
        alerts: { id: string }[];
      };
      assert.equal(b2.evaluation.status, 'warning');
      assert.ok(b2.alerts.length >= 1);
      const dismissed = (await (
        await fetch(`${base}/api/observability/budget/dismiss`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: b2.alerts[0].id }),
        })
      ).json()) as { removed: boolean };
      assert.equal(dismissed.removed, true);

      const csvRes = await fetch(`${base}/api/observability/cost-attribution?groupBy=model&format=csv`);
      assert.match(csvRes.headers.get('content-type') ?? '', /text\/csv/);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('gpt-x') && csvText.includes('claude-x'));
      assert.equal((await fetch(`${base}/api/observability/cost-attribution?groupBy=bad`)).status, 400);

      const cache = (await (await fetch(`${base}/api/observability/cache-diagnostics`)).json()) as { diagnosis: { totalEvents: number } };
      assert.equal(cache.diagnosis.totalEvents, 1);

      const ops = (await (await fetch(`${base}/api/observability/plugin-ops`)).json()) as { plugins: { pluginId: string }[] };
      assert.equal(ops.plugins[0].pluginId, 'demo');
      const restart = await fetch(`${base}/api/observability/plugin-ops/demo/restart`, { method: 'POST' });
      assert.equal(restart.status, 200);
      assert.deepEqual(reloaded, ['demo']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await otelRt.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
