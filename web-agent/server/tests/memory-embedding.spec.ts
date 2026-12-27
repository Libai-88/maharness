/** 本地 OpenAI 兼容 Embedding：配置校验、密钥只走环境变量、预算/成本记账、失败回退与向量查重。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { createMemoryRuntime, MemoryRuntimeError, type MemoryRuntime } from '../../core/memory/runtime';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

interface RecordedRequest {
  url: string;
  auth?: string;
  body: { model?: string; input?: string };
}

type VectorPlan = (input: string) => { status?: number; vector?: number[]; raw?: string };

function runtimeAt(root: string, injections?: Map<string, (value: unknown) => void>): MemoryRuntime {
  const ctx = {
    paths: { data: root },
    register() {},
    inject(key: string, apply: (value: unknown) => void) {
      if (injections) injections.set(key, apply);
      apply(undefined);
    },
    on() {
      return () => undefined;
    },
    logger: { info() {}, warn() {}, error() {} },
  } as unknown as PluginContext;
  return createMemoryRuntime(ctx);
}

function fixture(plan?: VectorPlan) {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-embed-'));
  const injections = new Map<string, (value: unknown) => void>();
  const clock = Date.now();
  const runtime = runtimeAt(root, injections);
  const admin = new MemoryAdminService(runtime, () => clock);
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { model?: string; input?: string };
      requests.push({
        url: req.url ?? '',
        auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        body,
      });
      const input = String(body.input ?? '');
      const result = plan ? plan(input) : { vector: [input.length, 1, 2, 3] };
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(result.raw ?? JSON.stringify({ data: [{ embedding: result.vector ?? [] }] }));
    });
  });
  let baseUrl = '';
  return {
    root,
    runtime,
    admin,
    governance: admin.governance,
    injections,
    requests,
    now: () => clock,
    async start() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      baseUrl = `http://127.0.0.1:${address.port}/v1`;
      return baseUrl;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function mountRoutes(admin: MemoryAdminService) {
  const handlers = new Map<string, (req: any, res: any) => unknown>();
  const app = {
    get: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`POST ${path}`, handler),
    patch: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PATCH ${path}`, handler),
    delete: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`DELETE ${path}`, handler),
    put: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PUT ${path}`, handler),
  } as unknown as Express;
  registerMemoryRoutes(app, { memory: admin } as unknown as RouteDeps);
  return async (key: string, req: Record<string, unknown>) => {
    const handler = handlers.get(key);
    assert.ok(handler, `路由未注册: ${key}`);
    const state: { status: number; body: any } = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        state.status = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
      setHeader() {},
      send() {},
    };
    await handler({ params: {}, query: {}, body: {}, tenantId: 'default', ...req }, res);
    return state;
  };
}

function isCode(code: string, status: number) {
  return (error: unknown) => error instanceof MemoryRuntimeError && error.code === code && error.status === status;
}

test('本地 embedding 配置与请求：URL/密钥校验、环境变量密钥、usage 记账、失败与维度错误回退、持久化重载', async () => {
  const f = fixture((input) => {
    if (input.includes('fail500')) return { status: 500, raw: '{"error":"boom"}' };
    if (input.includes('wrongdim')) return { vector: [1, 2] };
    if (input.includes('empty')) return { vector: [] };
    return { vector: [input.length, 2, 3, 4] };
  });
  process.env.TEST_MEM_EMBED_KEY = 'sk-test-secret';
  try {
    const baseUrl = await f.start();
    const call = mountRoutes(f.admin);
    const before = await call('GET /api/memory/embedding', {});
    assert.equal(before.body.enabled, false);
    assert.equal(before.body.source, 'none');
    assert.equal(before.body.status, 'disabled');
    assert.equal(before.body.apiKeyEnv, 'EMBEDDING_API_KEY');

    for (const body of [
      { enabled: true, baseUrl: 'ftp://127.0.0.1/v1', model: 'm' },
      { enabled: true, baseUrl: 'http://user:pass@127.0.0.1/v1', model: 'm' },
      { enabled: true, baseUrl, model: 'm', apiKeyEnv: 'lower_case' },
      { enabled: true, baseUrl },
      { enabled: 'yes', baseUrl, model: 'm' },
      { maxTokensPerMonth: -1 },
      { batchSize: 99 },
    ]) {
      const bad = await call('PATCH /api/memory/embedding', { body });
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.equal(bad.body.code, 'MEMORY_EMBEDDING_INVALID');
    }
    assert.equal((await call('GET /api/memory/embedding', {})).body.enabled, false);

    const patched = await call('PATCH /api/memory/embedding', {
      body: {
        enabled: true,
        baseUrl,
        model: 'fixture-embed',
        apiKeyEnv: 'TEST_MEM_EMBED_KEY',
        dimensions: 4,
        timeoutMs: 3000,
        maxTokensPerMonth: 100000,
        maxCostPerMonthUsd: 10,
        pricePerMillionTokens: 2,
      },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.enabled, true);
    assert.equal(patched.body.source, 'settings');
    assert.equal(patched.body.status, 'ok');
    assert.equal(patched.body.usage.calls, 0);
    assert.equal(patched.body.budget.tokensLimit, 100000);

    const disk = readFileSync(join(f.root, 'memory.json'), 'utf8');
    assert.equal(disk.includes('sk-test-secret'), false);
    assert.equal(disk.includes('"apiKey"'), false);
    assert.equal(disk.includes('TEST_MEM_EMBED_KEY'), true);

    const fact = await f.admin.create('default', { text: '我喜欢本地嵌入的向量' });
    assert.equal(f.runtime.vectors[fact.id]?.length, 4);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0]?.url, '/v1/embeddings');
    assert.equal(f.requests[0]?.auth, 'Bearer sk-test-secret');
    assert.equal(f.requests[0]?.body.model, 'fixture-embed');
    assert.equal(f.requests[0]?.body.input, '我喜欢本地嵌入的向量');

    const used = f.governance.getEmbedding('default');
    assert.equal(used.usage.calls, 1);
    assert.ok(used.usage.tokens > 0);
    assert.ok(used.usage.estimatedCostUsd > 0);
    assert.equal(used.usage.failures, 0);
    assert.equal(used.usage.lastError, undefined);
    assert.equal(used.budget.tokensUsed, used.usage.tokens);
    assert.ok(used.budget.tokensRemaining < 100000);

    const failed = await f.admin.create('default', { text: '触发 fail500 错误' });
    assert.equal(f.runtime.vectors[failed.id], undefined);
    await f.admin.create('default', { text: '触发 wrongdim 维度' });
    await f.admin.create('default', { text: '触发 empty 空向量' });
    const afterFailures = f.governance.getEmbedding('default');
    assert.equal(afterFailures.usage.calls, 1);
    assert.equal(afterFailures.usage.failures, 3);
    assert.equal(afterFailures.usage.tokens, used.usage.tokens);
    assert.ok(afterFailures.usage.lastError?.includes('空向量'));
    assert.equal(f.requests.length, 4);

    const reloaded = new MemoryAdminService(runtimeAt(f.root), () => f.now());
    const reloadedView = reloaded.governance.getEmbedding('default');
    assert.equal(reloadedView.enabled, true);
    assert.equal(reloadedView.source, 'settings');
    assert.equal(reloadedView.model, 'fixture-embed');
    assert.equal(reloadedView.usage.calls, 1);
    assert.equal(reloadedView.usage.failures, 3);

    delete process.env.TEST_MEM_EMBED_KEY;
    const noKey = await f.admin.create('default', { text: '无密钥本地模型请求' });
    assert.equal(f.runtime.vectors[noKey.id]?.length, 4);
    assert.equal(f.requests[4]?.auth, undefined);
    assert.equal(f.governance.getEmbedding('default').usage.calls, 2);

    const tested = await call('POST /api/memory/embedding/test', { body: {} });
    assert.equal(tested.status, 200);
    assert.equal(tested.body.ok, true);
    assert.equal(tested.body.dimensions, 4);
    assert.equal(tested.body.model, 'fixture-embed');
  } finally {
    delete process.env.TEST_MEM_EMBED_KEY;
    await f.close();
  }
});

test('embedding 月度预算与成本上限：超限拒绝且不发请求、预算状态 near_limit/exceeded、配置持久化失败回滚', async () => {
  const f = fixture((input) => ({ vector: [input.length, 1, 1, 1] }));
  try {
    const baseUrl = await f.start();
    const view = f.governance.updateEmbedding('default', {
      enabled: true,
      baseUrl,
      model: 'budget-embed',
      apiKeyEnv: '',
      dimensions: 4,
      maxTokensPerMonth: 6,
      maxCostPerMonthUsd: 0.5,
      pricePerMillionTokens: 100_000,
    });
    assert.equal(view.status, 'ok');
    assert.equal(view.budget.usedPercent, 0);

    const first = await f.runtime.embedText('default', '预算测试');
    assert.equal(first?.length, 4);
    assert.equal(f.requests.length, 1);
    let current = f.governance.getEmbedding('default');
    assert.equal(current.usage.tokens, 4);
    assert.equal(current.usage.calls, 1);
    assert.ok(Math.abs(current.usage.estimatedCostUsd - 0.4) < 1e-9);
    assert.equal(current.status, 'near_limit');
    assert.equal(current.budget.usedPercent, 80);
    assert.equal(current.budget.tokensRemaining, 2);
    assert.ok(Math.abs(current.budget.costRemaining - 0.1) < 1e-9);

    const denied = await f.runtime.embedText('default', '预算测试二');
    assert.equal(denied, undefined);
    assert.equal(f.requests.length, 1);
    current = f.governance.getEmbedding('default');
    assert.equal(current.usage.calls, 1);
    assert.equal(current.usage.tokens, 4);
    assert.equal(current.usage.budgetDenied, 1);
    assert.ok(current.usage.lastError?.includes('预算'));

    const tightened = f.governance.updateEmbedding('default', { maxCostPerMonthUsd: 0.4 });
    assert.equal(tightened.status, 'exceeded');
    assert.equal(tightened.budget.costRemaining, 0);
    assert.equal(tightened.budget.usedPercent, 100);

    const file = join(f.root, 'memory.json');
    rmSync(file);
    mkdirSync(file);
    assert.throws(() => f.governance.updateEmbedding('default', { enabled: false }), isCode('MEMORY_PERSIST_FAILED', 500));
    assert.equal(f.governance.getEmbedding('default').enabled, true);
  } finally {
    await f.close();
  }
});

test('service:embedding 注入回退、向量驱动语义查重与 HTTP embedding 测试端点', async () => {
  const f = fixture((input) => ({ vector: [input.length, 5, 6, 7] }));
  try {
    const baseUrl = await f.start();
    const call = mountRoutes(f.admin);
    assert.equal((await call('GET /api/memory/embedding', {})).body.source, 'none');

    const inject = f.injections.get('service:embedding');
    assert.ok(inject);
    inject({ model: 'svc-embed', embed: async (text: string) => (text.includes('猫') ? [1, 0, 0, 0] : [0, 1, 0, 0]) });

    const viaService = await call('GET /api/memory/embedding', {});
    assert.equal(viaService.body.source, 'service');
    assert.equal(viaService.body.serviceModel, 'svc-embed');
    assert.equal(viaService.body.status, 'ok');

    const existing = await f.admin.create('default', { text: '我喜欢猫' });
    assert.deepEqual(f.runtime.vectors[existing.id], [1, 0, 0, 0]);
    const extracted = await f.governance.extract('default', { text: '请记住：我特别喜欢猫咪' });
    const candidate = extracted.created[0];
    assert.ok(candidate);
    const promoted = await f.governance.promote('default', candidate.id, {});
    assert.equal(promoted.outcome, 'duplicate');
    assert.equal(promoted.factId, existing.id);
    assert.equal(f.runtime.facts.length, 1);
    assert.equal(f.runtime.facts[0]?.reinforceCount, 1);
    assert.equal(f.requests.length, 0);

    const probe = await call('POST /api/memory/embedding/test', {
      body: { baseUrl, model: 'fixture-embed', dimensions: 4, apiKeyEnv: '' },
    });
    assert.equal(probe.status, 200);
    assert.equal(probe.body.ok, true);
    assert.equal(probe.body.dimensions, 4);
    assert.ok(f.requests.length >= 1);
    assert.equal((await call('POST /api/memory/embedding/test', { body: { baseUrl: 'ftp://bad' } })).status, 400);

    const switched = await call('PATCH /api/memory/embedding', {
      body: { enabled: true, baseUrl, model: 'fixture-embed', dimensions: 4, apiKeyEnv: '' },
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.body.source, 'settings');
    assert.equal(switched.body.serviceModel, 'svc-embed');
    const fact = await f.admin.create('default', { text: '切换设置后的请求' });
    assert.deepEqual(f.runtime.vectors[fact.id], [String('切换设置后的请求').length, 5, 6, 7]);
  } finally {
    await f.close();
  }
});
