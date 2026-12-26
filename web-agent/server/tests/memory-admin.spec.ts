/** 长期记忆管理面：真实 memory.json 持久化、回收站/清理、审计字段、故障回滚与 HTTP 边界。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { MemoryRuntimeError, createMemoryRuntime, type MemoryRuntime } from '../../core/memory/runtime';
import memoryPlugin from '../../core/memory/index';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

function memoryContext(dataDir: string, services?: Map<string, unknown>): PluginContext {
  return {
    paths: { data: dataDir },
    register(entry: unknown) {
      const cap = entry as { kind?: string; service?: { id: string; instance: unknown } };
      if (cap.kind === 'service' && cap.service) services?.set(cap.service.id, cap.service.instance);
    },
    inject(_key: string, apply: (value: unknown) => void) {
      apply(undefined);
    },
    on() {
      return () => undefined;
    },
    logger: { info() {}, warn() {}, error() {} },
  } as unknown as PluginContext;
}

function runtimeAt(root: string): MemoryRuntime {
  return createMemoryRuntime(memoryContext(root));
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-admin-'));
  let clock = 1_800_000_000_000;
  const runtime = runtimeAt(root);
  const admin = new MemoryAdminService(runtime, () => clock);
  return {
    root,
    runtime,
    admin,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('管理面 CRUD：创建/置顶/编辑/冲突双向维护/持久化重载/删除后引用清理', async () => {
  const f = fixture();
  try {
    const first = await f.admin.create('default', {
      text: '用户偏好：所有报告用中文',
      pinned: true,
      confidence: 0.95,
      expiresAt: f.now() + 60_000,
    });
    assert.equal(first.pinned, true);
    assert.equal(first.status, 'active');
    assert.equal(first.source, 'user');

    const second = await f.admin.create('default', {
      text: '旧结论：偏好英文报告',
      conflictsWith: [first.id],
    });
    assert.deepEqual(second.conflictsWith, [first.id]);
    const list = f.admin.list('default', { filter: 'pinned' });
    assert.equal(list.total, 1);
    assert.equal(list.facts[0]?.id, first.id);
    assert.equal(list.stats.total, 2);
    assert.equal(list.stats.pinned, 1);

    const updated = await f.admin.update('default', second.id, { text: '更正：偏好中文报告', pinned: true, expiresAt: null });
    assert.equal(updated.text, '更正：偏好中文报告');
    assert.equal(updated.pinned, true);
    assert.equal(updated.expiresAt, undefined);
    const firstAfter = f.admin.list('default', { q: '所有报告' }).facts[0];
    assert.deepEqual(firstAfter?.conflictsWith, [second.id]);

    const cleared = await f.admin.update('default', second.id, { conflictsWith: [] });
    assert.deepEqual(cleared.conflictsWith, []);
    assert.deepEqual(f.admin.list('default', { q: '所有报告' }).facts[0]?.conflictsWith, []);

    const reloaded = runtimeAt(f.root);
    const persisted = reloaded.facts.find((fact) => fact.id === first.id);
    assert.equal(persisted?.pinned, true);
    assert.equal(persisted?.conflictsWith.length, 0);

    const removed = f.admin.remove('default', first.id);
    assert.equal(removed.removed, first.id);
    assert.equal(removed.count, 1);
    assert.equal(
      f.runtime.facts.some((fact) => fact.id === first.id),
      false,
    );
  } finally {
    f.cleanup();
  }
});

test('管理面状态流转：过期/撤回/恢复/批量清理与搜索分页', async () => {
  const f = fixture();
  try {
    await f.admin.create('default', { text: '一直有效的事实' });
    const expiring = await f.admin.create('default', { text: '即将过期的事实', expiresAt: f.now() + 1_000 });
    const revoked = await f.admin.create('default', { text: '将被撤回的事实' });
    f.admin.revoke('default', revoked.id);
    f.advance(2_000);

    const stats = f.admin.stats('default');
    assert.deepEqual(
      { total: stats.total, active: stats.active, expired: stats.expired, revoked: stats.revoked },
      { total: 3, active: 1, expired: 1, revoked: 1 },
    );
    assert.deepEqual(
      f.admin.list('default', { filter: 'expired' }).facts.map((fact) => fact.id),
      [expiring.id],
    );
    assert.equal(f.admin.list('default', { filter: 'revoked' }).facts[0]?.id, revoked.id);

    const restored = f.admin.restore('default', revoked.id);
    assert.equal(restored.status, 'active');
    const expiredCleanup = f.admin.cleanup('default', { mode: 'expired' });
    assert.deepEqual(expiredCleanup, { removed: 1, ids: [expiring.id] });
    f.admin.revoke('default', revoked.id);
    assert.equal(f.admin.list('default', { q: '一直有效' }).total, 1);
    const page = f.admin.list('default', { limit: 1, offset: 1 });
    assert.equal(page.total, 2);
    assert.equal(page.facts.length, 1);
    const cleanup = f.admin.cleanup('default', { mode: 'revoked' });
    assert.deepEqual(cleanup, { removed: 1, ids: [revoked.id] });

    await assert.rejects(
      () => f.admin.create('default', { text: 'api_key=sk-live-secret' }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_SENSITIVE' && error.status === 422,
    );
    await assert.rejects(
      () => f.admin.create('default', { text: '冲突不存在', conflictsWith: ['missing'] }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_CONFLICT_NOT_FOUND',
    );
    assert.equal(f.admin.list('tenant-b').total, 0);
  } finally {
    f.cleanup();
  }
});

test('核心记忆块：编辑/校验/容量上限/删除与凭据拒绝', () => {
  const f = fixture();
  try {
    const block = f.admin.setBlock('default', 'user-profile', '中文回复，简洁直接');
    assert.equal(block.name, 'user-profile');
    f.admin.setBlock('default', 'user-profile', '中文回复，先给结论');
    assert.equal(f.admin.listBlocks('default')[0]?.content, '中文回复，先给结论');
    const secondTenant = f.admin.setBlock('tenant-b', 'user-profile', 'English replies');
    assert.equal(secondTenant.content, 'English replies');
    assert.equal(f.admin.listBlocks('default').length, 1);
    assert.throws(
      () => f.admin.setBlock('default', 'bad', '读取 .env.production'),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_SENSITIVE',
    );
    for (let index = 0; index < 31; index++) f.admin.setBlock('default', `block-${index}`, `内容 ${index}`);
    assert.throws(
      () => f.admin.setBlock('default', 'one-too-many', '超出上限'),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_BLOCK_LIMIT',
    );
    assert.deepEqual(f.admin.deleteBlock('default', 'user-profile'), { removed: 'user-profile', blockCount: 31 });
    assert.throws(
      () => f.admin.deleteBlock('default', 'user-profile'),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_BLOCK_NOT_FOUND',
    );
  } finally {
    f.cleanup();
  }
});

test('持久化失败回滚内存状态：磁盘写失败抛 MEMORY_PERSIST_FAILED 且不留下半成品', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-fail-'));
  try {
    mkdirSync(join(root, 'memory.json')); // 目标是目录：读取失败按空库启动，写入 rename 必然失败
    const runtime = runtimeAt(root);
    const admin = new MemoryAdminService(runtime);
    await assert.rejects(
      () => admin.create('default', { text: '这条写入必须失败回滚' }),
      (caught: unknown) => caught instanceof MemoryRuntimeError && caught.code === 'MEMORY_PERSIST_FAILED',
    );
    assert.equal(runtime.facts.length, 0);
    assert.equal(admin.list('default').stats.total, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    const state: { status: number; body: unknown } = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        state.status = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
    };
    await handler({ params: {}, query: {}, body: {}, tenantId: 'default', ...req }, res);
    return state;
  };
}

test('HTTP 路由：读写权限、参数校验、租户隔离、核心块与清理端点', async () => {
  const f = fixture();
  try {
    const call = mountRoutes(f.admin);
    const denied = await call('POST /api/memory/facts', {
      body: { text: '只读角色不可写' },
      apiRole: 'readonly',
    });
    assert.equal(denied.status, 403);

    const created = await call('POST /api/memory/facts', { body: { text: '路由创建的记忆', pinned: true } });
    assert.equal(created.status, 201);
    const factId = (created.body as { fact: { id: string } }).fact.id;
    const invalid = await call('GET /api/memory', { query: { filter: 'bogus' } });
    assert.equal(invalid.status, 400);
    assert.equal((invalid.body as { code: string }).code, 'MEMORY_INVALID_FILTER');

    const pinned = await call('GET /api/memory', { query: { filter: 'pinned', q: '路由' } });
    assert.equal(pinned.status, 200);
    assert.equal((pinned.body as { total: number }).total, 1);
    const otherTenant = await call('GET /api/memory', { tenantId: 'tenant-b' });
    assert.equal((otherTenant.body as { total: number }).total, 0);

    const patched = await call('PATCH /api/memory/facts/:id', {
      params: { id: factId },
      body: { text: '路由编辑后的记忆', pinned: false },
    });
    assert.equal(patched.status, 200);
    const revoked = await call('POST /api/memory/facts/:id/revoke', { params: { id: factId } });
    assert.equal((revoked.body as { fact: { status: string } }).fact.status, 'revoked');
    const restored = await call('POST /api/memory/facts/:id/restore', { params: { id: factId } });
    assert.equal((restored.body as { fact: { status: string } }).fact.status, 'active');

    const block = await call('PUT /api/memory/blocks/:name', { params: { name: 'prefs' }, body: { content: '优先中文输出' } });
    assert.equal(block.status, 200);
    assert.equal((block.body as { blocks: { content: string }[] }).blocks[0]?.content, '优先中文输出');
    const removeBlock = await call('DELETE /api/memory/blocks/:name', { params: { name: 'prefs' } });
    assert.equal((removeBlock.body as { removed: string }).removed, 'prefs');

    const cleanup = await call('POST /api/memory/cleanup', { body: { mode: 'both' } });
    assert.equal(cleanup.status, 200);
    const removed = await call('DELETE /api/memory/facts/:id', { params: { id: factId } });
    assert.equal(removed.status, 200);
    assert.equal((removed.body as { removed: string }).removed, factId);
    const missing = await call('PATCH /api/memory/facts/:id', { params: { id: factId }, body: { pinned: true } });
    assert.equal(missing.status, 404);
  } finally {
    f.cleanup();
  }
});

test('memory 插件注册 service:memory，供宿主管理面与 Agent 工具共享同一 runtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-plugin-'));
  try {
    const services = new Map<string, unknown>();
    (memoryPlugin as { onLoad(ctx: PluginContext): void }).onLoad(memoryContext(root, services));
    assert.ok(services.get('memory') instanceof MemoryAdminService);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
