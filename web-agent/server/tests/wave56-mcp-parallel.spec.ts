import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { HttpConnection } from '../../core/mcp/http-connection';
import type { ServerCfg } from '../../core/mcp/protocol';
import { createMcpAdminService, type McpAdminRuntimeLike } from '../../core/mcp/admin-center/mcp-admin-service';

test('HTTP MCP 并发 toolsCall 使用唯一递增 JSON-RPC id（修复硬编码 id:3 并发碰撞）且乱序响应不串包', async () => {
  const seenIds: number[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw) as { id: number; params?: { arguments?: { v?: number } } };
      seenIds.push(body.id);
      const v = body.params?.arguments?.v ?? -1;
      const delay = (8 - v) * 12;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `v:${v}` }] } }));
      }, delay);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const port = (server.address() as AddressInfo).port;
    const cfg: ServerCfg = { type: 'http', url: `http://127.0.0.1:${port}/mcp`, allowPrivate: true };
    const conn = new HttpConnection('test-http', cfg);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => conn.toolsCall('echo', { v: i })));
    assert.equal(seenIds.length, 8);
    assert.equal(new Set(seenIds).size, 8, `8 个并发请求的 JSON-RPC id 必须全部唯一，实际=${seenIds.join(',')}`);
    assert.ok(seenIds.every((id) => Number.isInteger(id) && id >= 10));
    results.forEach((r, i) => {
      assert.equal(r.content?.[0]?.text, `v:${i}`);
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('MCP 管理服务支持 parallel / parallelReadOnly 白名单热更新，非法类型拒绝且不污染持久化配置', () => {
  const store: Record<string, unknown> = { 'mcp.servers': { srv: { type: 'http', url: 'http://127.0.0.1:9999/mcp', approval: false } } };
  const reapplied: string[] = [];
  const fakeRuntime: McpAdminRuntimeLike = {
    get servers() {
      return (store['mcp.servers'] ?? {}) as Record<string, ServerCfg>;
    },
    statusSnapshot: () => [],
    reapplyPolicies: (name) => {
      reapplied.push(name);
      return { appliedOnline: false, states: [] };
    },
    reconnectNow: async () => ({ ok: true }),
    connection: () => undefined,
    guarded: (_n, _c, fn) => fn(),
  };
  const config = {
    get: <T>(k: string, def?: T) => (store[k] as T) ?? (def as T),
    set: (k: string, v: unknown) => (store[k] = v),
    persist: (k: string, v: unknown) => (store[k] = v),
  };
  const storage = { read: () => null, write: () => {}, remove: () => {} };
  const svc = createMcpAdminService({ config: config as never, storage, runtime: fakeRuntime });
  try {
    const item = svc.setToolPolicy('srv', { tool: 'search_docs', parallel: false });
    assert.equal(item.toolPolicies.search_docs?.parallel, false);
    assert.ok(reapplied.includes('srv'));

    assert.throws(() => svc.setToolPolicy('srv', { tool: 'search_docs', parallel: 'yes' }), /parallel 必须是布尔值/);
    assert.equal(svc.getServer('srv').toolPolicies.search_docs?.parallel, false, '非法 parallel 类型不得覆盖已保存策略');

    const s2 = svc.updateServerPolicy('srv', { parallelReadOnly: false });
    assert.equal(s2.parallelReadOnly, false);
    assert.throws(() => svc.updateServerPolicy('srv', { parallelReadOnly: 1 }), /parallelReadOnly 必须是布尔值/);
  } finally {
    svc.dispose();
  }
});
