/**
 * Wave 5.1 MCP 管理测试：脱敏策略、真实 McpRuntime 零网络热重载、prompt allowlist、
 * Prompt 模板工作台 CRUD/渲染/导入导出冲突合并、自动重连退避与 REST 权限守卫。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, test } from 'node:test';
import express from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import type { ServerCfg } from '../../core/mcp/protocol';
import { McpRuntime } from '../../core/mcp/runtime';
import { createMcpAdminService, type McpAdminRuntimeLike } from '../../core/mcp/admin-center/mcp-admin-service';
import { computeReconnectDelay, McpAutoReconnectSupervisor, normalizeReconnectConfig } from '../../core/mcp/admin-center/reconnect-policy';
import { PromptTemplateLibrary } from '../../core/mcp/admin-center/prompt-templates';
import { registerMcpAdminRoutes } from '../routes/mcp-admin';
import { registerApiAuthorization } from '../http/authorization';
import type { RouteDeps } from '../routes/shared';

function makeFakeConfig(initialServers: Record<string, ServerCfg>) {
  const store: Record<string, unknown> = { 'mcp.servers': structuredClone(initialServers) };
  const persisted: string[] = [];
  return {
    store,
    persisted,
    get<T>(key: string, def?: T): T {
      return (key in store ? store[key] : def) as T;
    },
    set(key: string, value: unknown) {
      store[key] = value;
    },
    persist(key: string, value: unknown) {
      store[key] = value;
      persisted.push(key);
    },
    section: () => ({}),
    watch: () => () => {},
  };
}

function makeMemoryStorage() {
  const files = new Map<string, string>();
  return {
    files,
    read: (name: string) => files.get(name) ?? null,
    write: (name: string, data: string) => {
      files.set(name, data);
    },
    remove: (name: string) => {
      files.delete(name);
    },
  };
}

describe('MCP 管理：策略脱敏、热更新与 prompt 权限', () => {
  test('listServers 只暴露 env/header 键名，绝不泄露值', () => {
    const cfg = makeFakeConfig({
      demo: {
        type: 'http',
        url: 'http://127.0.0.1:9999/mcp',
        env: { API_KEY: 'super-secret-value-123' },
        headers: { Authorization: 'Bearer super-secret-token-456' },
        approval: true,
      },
    });
    const fakeRuntime: McpAdminRuntimeLike = {
      get servers() {
        return cfg.get<Record<string, ServerCfg>>('mcp.servers', {});
      },
      statusSnapshot: () => [],
      reapplyPolicies: () => ({ appliedOnline: false, states: [] }),
      reconnectNow: async () => ({ ok: true }),
      connection: () => undefined,
      guarded: (_n, _c, fn) => fn(),
    };
    const svc = createMcpAdminService({ config: cfg as never, storage: makeMemoryStorage(), runtime: fakeRuntime });
    try {
      const item = svc.listServers()[0];
      assert.deepEqual(item.envKeys, ['API_KEY']);
      assert.deepEqual(item.headerKeys, ['Authorization']);
      const serialized = JSON.stringify(svc.listServers());
      assert.ok(!serialized.includes('super-secret-value-123'));
      assert.ok(!serialized.includes('super-secret-token-456'));
    } finally {
      svc.dispose();
    }
  });

  test('McpRuntime.reapplyPolicies：工具禁用与免审批立即热生效，不重新连接 server', async () => {
    const cfg = makeFakeConfig({
      hot: { type: 'http', url: 'http://127.0.0.1:9999/mcp', approval: true },
    });
    const registered = new Map<string, { approval?: boolean }>();
    let unregCount = 0;
    const fakeCtx = {
      config: cfg,
      register: (reg: { kind: string; tool: { name: string; approval?: boolean } }) => {
        registered.set(reg.tool.name, reg.tool);
        return () => {
          registered.delete(reg.tool.name);
          unregCount += 1;
        };
      },
      provide: () => undefined,
    } as unknown as PluginContext;
    const runtime = new McpRuntime(fakeCtx);
    let toolsListCalls = 0;
    const mockConn = {
      initialized: true,
      initialize: async () => undefined,
      toolsList: async () => {
        toolsListCalls += 1;
        return [
          { name: 'read_doc', description: '读文档', inputSchema: { type: 'object' } },
          { name: 'delete_doc', description: '删文档', inputSchema: { type: 'object' } },
        ];
      },
      toolsCall: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      close: () => undefined,
    };
    // 直接塞入连接表模拟已连接会话，再触发真实 refresh 缓存 exposed tools
    (runtime as unknown as { connections: Map<string, unknown> }).connections.set('hot', mockConn);
    await runtime.refresh('hot', cfg.get<Record<string, ServerCfg>>('mcp.servers').hot, true);
    assert.equal(registered.size, 2);
    assert.equal(registered.get('mcp_hot_delete_doc')?.approval, true, '默认工具需审批');
    assert.equal(toolsListCalls, 1);

    const svc = createMcpAdminService({ config: cfg as never, storage: makeMemoryStorage(), runtime });
    try {
      svc.setToolPolicy('hot', { tool: 'delete_doc', enabled: false });
      assert.equal(registered.has('mcp_hot_delete_doc'), false, '被禁用工具立即从内核注销');
      assert.equal(registered.has('mcp_hot_read_doc'), true);
      assert.ok(cfg.persisted.includes('mcp.servers'), '配置变更已持久化');

      svc.updateServerPolicy('hot', { approval: false });
      assert.equal(registered.get('mcp_hot_read_doc')?.approval, false, '免审批策略立即刷新到重注册工具定义');
      assert.equal(toolsListCalls, 1, '热更新全程未再次请求 tools/list');
      assert.ok(unregCount >= 2);
    } finally {
      svc.dispose();
    }
  });

  test('远程 Prompt 读取严格受 prompts allowlist 限制且标记不可信内容', async () => {
    const cfg = makeFakeConfig({
      p1: { type: 'http', url: 'http://127.0.0.1:9999/mcp', prompts: ['daily-summary'] },
    });
    const fakeConn = {
      promptsList: async () => [
        { name: 'daily-summary', description: '日报模板' },
        { name: 'secret-internal', description: '未授权模板' },
      ],
      promptsGet: async (name: string) => ({
        description: name,
        messages: [{ role: 'user', content: { type: 'text', text: '总结今天' } }],
      }),
    } as never;
    const fakeRuntime: McpAdminRuntimeLike = {
      get servers() {
        return cfg.get<Record<string, ServerCfg>>('mcp.servers', {});
      },
      statusSnapshot: () => [{ name: 'p1', state: 'connected', tools: 0 }] as never,
      reapplyPolicies: () => ({ appliedOnline: true, states: [] }),
      reconnectNow: async () => ({ ok: true }),
      connection: () => fakeConn,
      guarded: (_n, _c, fn) => fn(),
    };
    const svc = createMcpAdminService({ config: cfg as never, storage: makeMemoryStorage(), runtime: fakeRuntime });
    try {
      const list = await svc.listRemotePrompts('p1');
      assert.deepEqual(
        list.prompts.map((p) => p.name),
        ['daily-summary'],
      );
      await assert.rejects(svc.getRemotePrompt('p1', 'secret-internal'), (err: { code?: string }) => err.code === 'PROMPT_NOT_ALLOWED');
      const got = await svc.getRemotePrompt('p1', 'daily-summary');
      assert.equal(got.contentTrust, 'untrusted');
      assert.equal(got.messages?.length, 1);
    } finally {
      svc.dispose();
    }
  });
});

describe('Prompt 模板工作台与自动重连退避', () => {
  test('CRUD、变量渲染缺失检测、收藏排序与三种导入冲突策略', () => {
    const lib = new PromptTemplateLibrary(makeMemoryStorage());
    const t1 = lib.create({ title: '代码审查', content: '请审查 {{file}} 中的 {{issue_type}} 问题', tags: ['dev'], favorite: false });
    assert.deepEqual(
      t1.arguments.map((a) => a.name),
      ['file', 'issue_type'],
    );
    const missing = lib.render(t1.id, { file: 'a.ts' });
    assert.deepEqual(missing.missing, ['issue_type']);
    const okRender = lib.render(t1.id, { file: 'a.ts', issue_type: '并发安全' });
    assert.equal(okRender.text, '请审查 a.ts 中的 并发安全 问题');
    assert.deepEqual(okRender.missing, []);

    lib.update(t1.id, { favorite: true });
    assert.equal(lib.list({ favorite: true }).length, 1);
    assert.equal(lib.list({ query: '审查' }).length, 1);

    const bundle = lib.exportBundle();
    assert.equal(bundle.templates.length, 1);
    const skip = lib.importBundle(bundle, 'skip');
    assert.equal(skip.skipped, 1);
    const renamed = lib.importBundle(bundle, 'rename');
    assert.equal(renamed.renamed, 1);
    assert.equal(lib.list().length, 2);
    const modifiedBundle = { ...bundle, templates: [{ ...bundle.templates[0], title: '代码审查（已改）', content: '审查 {{file}}' }] };
    const overwritten = lib.importBundle(modifiedBundle, 'overwrite');
    assert.equal(overwritten.overwritten, 1);
    assert.ok(lib.list().some((t) => t.title === '代码审查（已改）'));
    assert.equal(lib.delete(t1.id), true);
  });

  test('退避计算指数增长封顶与 ±20% 抖动边界', () => {
    const cfg = normalizeReconnectConfig({ auto: true, backoffMs: 1000, maxBackoffMs: 8000, maxAttempts: 3 });
    assert.equal(cfg.auto, true);
    assert.equal(
      computeReconnectDelay(cfg, 1, () => 0.5),
      1000,
    );
    assert.equal(
      computeReconnectDelay(cfg, 2, () => 0.5),
      2000,
    );
    assert.equal(
      computeReconnectDelay(cfg, 4, () => 0.5),
      8000,
      '超过 maxBackoffMs 封顶',
    );
    const low = computeReconnectDelay(cfg, 1, () => 0);
    const high = computeReconnectDelay(cfg, 1, () => 1);
    assert.ok(low >= 800 && low < 1000);
    assert.ok(high > 1000 && high <= 1200);
  });

  test('自动重连监督器：auth-required 不自动拉起、连续失败指数退避直至 exhausted，手动复位可恢复', async () => {
    let now = 10_000;
    let calls = 0;
    let failNext = true;
    let state: 'error' | 'auth-required' | 'connected' = 'error';
    const supervisor = new McpAutoReconnectSupervisor({
      targets: () => [
        { name: 'srv', state, reconnect: normalizeReconnectConfig({ auto: true, maxAttempts: 2, backoffMs: 1000, maxBackoffMs: 8000 }) },
      ],
      reconnectNow: async () => {
        calls += 1;
        if (failNext) return false;
        state = 'connected';
        return true;
      },
      now: () => now,
      random: () => 0.5, // 固定无抖动便于断言精确毫秒
    });
    supervisor.start();
    try {
      assert.equal(await supervisor.tick(), 1, '第 1 次立即重试');
      assert.equal(await supervisor.tick(), 0, '退避窗口内不重复拉起');
      now += 1001;
      assert.equal(await supervisor.tick(), 1, '退避到期后第 2 次重试');
      assert.equal(await supervisor.tick(), 0, '已达 maxAttempts=2，标记 exhausted 不再自动重试');
      assert.equal(calls, 2);
      assert.equal(supervisor.statusSnapshot().srv.exhausted, true);

      supervisor.resetServer('srv');
      state = 'auth-required';
      failNext = false;
      assert.equal(await supervisor.tick(), 0, 'auth-required 状态绝不自动拉起');
      state = 'error';
      assert.equal(await supervisor.tick(), 1, '手动 reset 后恢复重试');
      assert.equal(supervisor.statusSnapshot().srv, undefined, '重连成功后清除退避历史');
    } finally {
      supervisor.stop();
    }
  });
});

describe('MCP REST 路由与权限守卫', () => {
  test('路由参数/状态码映射正确；非 admin token 一律 403', async () => {
    const svc = createMcpAdminService({
      config: makeFakeConfig({ s1: { type: 'http', url: 'http://127.0.0.1:1234/mcp' } }) as never,
      storage: makeMemoryStorage(),
      runtime: {
        get servers() {
          return { s1: { type: 'http' as const, url: 'http://127.0.0.1:1234/mcp' } };
        },
        statusSnapshot: () => [],
        reapplyPolicies: () => ({ appliedOnline: false, states: [] }),
        reconnectNow: async () => ({ ok: true, tools: 3 }),
        connection: () => undefined,
        guarded: (_n, _c, fn) => fn(),
      },
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { apiRole?: string }).apiRole = req.headers['x-role'] as string | undefined;
      next();
    });
    registerApiAuthorization(app);
    const deps = {
      kernel: { plugins: { resolveService: (id: string) => (id === 'service:mcp-admin' ? svc : undefined) } },
      store: { appendAuthorizationAudit: () => undefined },
    } as unknown as RouteDeps;
    registerMcpAdminRoutes(app, deps);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const list = await fetch(`${base}/api/mcp/servers`, { headers: { 'x-role': 'viewer' } });
      assert.equal(list.status, 403, '/api/mcp 整组纳入 admin token 守卫');

      const okList = (await (await fetch(`${base}/api/mcp/servers`)).json()) as Record<string, any>;
      assert.equal(okList.servers[0].name, 's1');

      const policy = await fetch(`${base}/api/mcp/servers/s1/tool-policy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'fs_write', enabled: false }),
      });
      assert.equal(policy.status, 200);
      assert.equal(((await policy.json()) as Record<string, any>).server.toolPolicies.fs_write.enabled, false);

      const notFound = await fetch(`${base}/api/mcp/servers/ghost/policy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approval: false }),
      });
      assert.equal(notFound.status, 404);

      const tplRes = await fetch(`${base}/api/mcp/prompt-templates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '测试模板', content: '你好 {{name}}' }),
      });
      assert.equal(tplRes.status, 201);
      const tpl = ((await tplRes.json()) as Record<string, any>).template;
      const render = (await (
        await fetch(`${base}/api/mcp/prompt-templates/render`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: tpl.id, vars: { name: '爸爸' } }),
        })
      ).json()) as Record<string, any>;
      assert.equal(render.text, '你好 爸爸');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      svc.dispose();
    }
  });
});
