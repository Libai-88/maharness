import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { LocalEngineRuntime } from '../local-engine-runtime';
import { JsonlExternalAgentAdapter } from '../process-adapter';
import { externalAgentsFromConfig, normalizeExternalAgentConfigs } from '../registry';
import { registerExternalAgentTool } from '../tool';
import type { ExternalAgentConfig } from '../types';
import { recordSubagentCost, resetSubagentCostLedger, subagentCostSnapshot } from '../../cost-ledger';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'fake-agent.mjs');
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function createAdapter(overrides: Partial<ExternalAgentConfig> = {}) {
  return new JsonlExternalAgentAdapter({
    id: 'fake',
    enabled: true,
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3000,
    minIntervalMs: 0,
    ...overrides,
  });
}

describe('本地引擎 EngineAdapter v1', () => {
  test('probe 探测可执行文件是否存在，不执行目标程序', async () => {
    const ok = await createAdapter().probe();
    assert.equal(ok.ok, true);
    assert.ok(ok.resolvedPath);
    const missing = await createAdapter({ command: 'maharness-no-such-command-xyz' }).probe();
    assert.equal(missing.ok, false);
    assert.match(missing.error ?? '', /找不到可执行文件/);
  });

  test('并发上限与不排队策略：运行中再调用立即返回 engine_busy', async () => {
    const engine = createAdapter({ maxConcurrency: 1, maxQueue: 0 });
    const first = engine.run({ objective: 'delay:250', mode: 'read', workspace: tmpdir() });
    await delay(40);
    assert.equal(engine.status().running, 1);
    const second = await engine.run({ objective: 'second', mode: 'read', workspace: tmpdir() });
    assert.equal(second.ok, false);
    assert.equal(second.failure, 'engine_busy');
    const firstResult = await first;
    assert.equal(firstResult.ok, true);
    assert.equal(engine.status().running, 0);
  });

  test('排队中取消会及时返回 cancelled，不启动子进程', async () => {
    const engine = createAdapter({ maxConcurrency: 1, maxQueue: 2 });
    const first = engine.run({ objective: 'delay:400', mode: 'read', workspace: tmpdir() });
    await delay(30);
    const controller = new AbortController();
    const queued = engine.run({ objective: 'queued', mode: 'read', workspace: tmpdir(), signal: controller.signal });
    await delay(30);
    assert.equal(engine.status().queued, 1);
    controller.abort();
    const queuedResult = await queued;
    assert.equal(queuedResult.failure, 'cancelled');
    assert.equal(queuedResult.cancelled, true);
    const firstResult = await first;
    assert.equal(firstResult.ok, true);
  });

  test('最小启动间隔让第二个请求排队等待', async () => {
    const engine = createAdapter({ maxConcurrency: 2, minIntervalMs: 160 });
    const startedAt = Date.now();
    const [first, second] = await Promise.all([
      engine.run({ objective: 'first', mode: 'read', workspace: tmpdir() }),
      engine.run({ objective: 'second', mode: 'read', workspace: tmpdir() }),
    ]);
    const elapsed = Date.now() - startedAt;
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.ok(elapsed >= 130, `elapsed=${elapsed}`);
    assert.ok((second.queueWaitMs ?? 0) >= 100, `queueWaitMs=${second.queueWaitMs}`);
  });

  test('识别 429 限流并记录冷却与 Retry-After', async () => {
    const engine = createAdapter({ rateLimitCooldownMs: 250, maxConcurrency: 1 });
    const result = await engine.run({ objective: 'rate-limit', mode: 'read', workspace: tmpdir() });
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'rate_limited');
    assert.equal(result.retryAfterMs, 1000);
    const status = engine.status();
    assert.equal(status.lastFailure, 'rate_limited');
    assert.ok(status.cooldownRemainingMs > 500, `cooldown=${status.cooldownRemainingMs}`);
  });

  test('sessionResume 开启时把上一轮 sessionId 传给下一轮，关闭时不传', async () => {
    const resumed = createAdapter({ sessionResume: true });
    await resumed.run({ objective: 'start', mode: 'read', workspace: tmpdir() });
    const echoed = await resumed.run({ objective: 'echo-session', mode: 'read', workspace: tmpdir() });
    assert.equal(echoed.answer, 'external-session-1');
    const fresh = createAdapter({ sessionResume: false });
    await fresh.run({ objective: 'start', mode: 'read', workspace: tmpdir() });
    const plain = await fresh.run({ objective: 'echo-session', mode: 'read', workspace: tmpdir() });
    assert.equal(plain.answer, 'none');
  });

  test('能力矩阵、失败自动重试与成本上限：超过上限按 cost_exceeded 失败', async () => {
    const reader = createAdapter({ allowWrite: false, sessionResume: false, maxRetries: 0 });
    assert.deepEqual(reader.capabilities(), { read: true, review: true, write: false, resume: false });
    const writer = createAdapter({ allowWrite: true, sessionResume: true, maxRetries: 2, maxCostUsd: 0.02 });
    assert.deepEqual(writer.capabilities(), { read: true, review: true, write: true, resume: true });
    const dir = mkdtempSync(join(tmpdir(), 'maharness-retry-'));
    try {
      const retried = await writer.run({ objective: 'flaky-once', mode: 'read', workspace: dir });
      assert.equal(retried.ok, true);
      assert.equal(retried.attempts, 2);
      const capped = await writer.run({ objective: 'costly', mode: 'read', workspace: dir });
      assert.equal(capped.ok, false);
      assert.equal(capped.failure, 'cost_exceeded');
      assert.equal(capped.answer, undefined);
      assert.match(capped.error ?? '', /超过上限/);
      const noRetry = createAdapter({ maxRetries: 0 });
      const failed = await noRetry.run({ objective: 'fail', mode: 'read', workspace: dir });
      assert.equal(failed.ok, false);
      assert.equal(failed.attempts, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('子代理成本账本按父任务分组并汇总 token/成本/耗时', () => {
    resetSubagentCostLedger();
    recordSubagentCost({
      id: 'sub-1',
      kind: 'subagent',
      parentRunId: 'run-1',
      objective: '梳理依赖',
      model: 'm1',
      startedAt: 100,
      durationMs: 500,
      tokensIn: 100,
      tokensOut: 20,
      costUsd: 0.01,
      costStatus: 'reported',
      status: 'ok',
    });
    recordSubagentCost({
      kind: 'external',
      parentRunId: 'run-1',
      objective: '外部审查',
      engineId: 'claude-code',
      startedAt: 200,
      durationMs: 300,
      tokensIn: 50,
      tokensOut: 10,
      costUsd: 0,
      costStatus: 'unknown',
      status: 'error',
      error: 'exit 3',
    });
    const snap = subagentCostSnapshot();
    assert.equal(snap.totalCalls, 2);
    assert.equal(snap.groups.length, 1);
    assert.equal(snap.groups[0].groupId, 'run:run-1');
    assert.equal(snap.groups[0].costUsd, 0.01);
    assert.equal(snap.groups[0].items[0].id.length > 0, true);
    resetSubagentCostLedger();
  });

  test('配置归一化给出默认值与可读错误，坏项不阻塞合法项', () => {
    const result = normalizeExternalAgentConfigs([
      { id: 'ok', command: process.execPath, enabled: true, maxConcurrency: 99, maxQueue: -3 },
      { id: 'ok', command: process.execPath, enabled: true },
      { id: 'bad id', command: process.execPath },
      { id: 'no-command' },
    ]);
    assert.equal(result.configs.length, 1);
    assert.equal(result.configs[0].id, 'ok');
    assert.equal(result.configs[0].maxConcurrency, 8);
    assert.equal(result.configs[0].maxQueue, 0);
    assert.equal(result.errors.length, 3);
  });

  test('LocalEngineRuntime 复用未变实例、重建变更实例并在禁用后仍可探测', async () => {
    const runtime = new LocalEngineRuntime();
    const base = { id: 'fake', command: process.execPath, args: [fixture], enabled: true };
    const first = runtime.applyConfig([base]);
    assert.equal(first.enabled, 1);
    const adapterA = runtime.adapters()[0];
    runtime.applyConfig([base]);
    assert.equal(runtime.adapters()[0], adapterA);
    const second = runtime.applyConfig([{ ...base, displayName: 'Fake Engine' }]);
    assert.notEqual(runtime.adapters()[0], adapterA);
    assert.equal(second.engines[0].displayName, 'Fake Engine');
    const disabled = runtime.applyConfig([{ ...base, enabled: false }]);
    assert.equal(disabled.enabled, 0);
    assert.equal(runtime.adapters().length, 0);
    assert.equal(disabled.engines[0].status, undefined);
    const probe = await runtime.probe('fake');
    assert.equal(probe.ok, true);
    const missing = await runtime.probe('missing');
    assert.equal(missing.ok, false);
  });

  test('外部代理工具按启用/可写配置注册，撤销后可随热更新重新挂载', () => {
    const tools = new Map<string, string>();
    const fakeCtx = {
      register: (cap: { tool: { name: string } }) => {
        tools.set(cap.tool.name, cap.tool.name);
        return () => {
          tools.delete(cap.tool.name);
        };
      },
    } as never;
    const source = () =>
      externalAgentsFromConfig([{ id: 'writer', command: process.execPath, args: [fixture], enabled: true, allowWrite: true }]);
    const dispose = registerExternalAgentTool(fakeCtx, source);
    assert.deepEqual([...tools.keys()].sort(), ['apply_external_changes', 'run_external_agent']);
    dispose();
    assert.equal(tools.size, 0);
    const emptyDispose = registerExternalAgentTool(fakeCtx, () => externalAgentsFromConfig([]));
    assert.equal(tools.size, 0);
    emptyDispose();
  });
});
