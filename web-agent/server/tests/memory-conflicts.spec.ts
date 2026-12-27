/** 长期记忆冲突解决：列清单、解除/保留/合并语义、引用转移、撤回与持久化/回滚、HTTP 权限与错误码。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { MemoryRuntimeError, createMemoryRuntime, type EmbeddingService } from '../../core/memory/runtime';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

function context(dataDir: string, embedding?: EmbeddingService): PluginContext {
  return {
    paths: { data: dataDir },
    register() {},
    inject(_key: string, apply: (value: unknown) => void) {
      apply(embedding);
    },
    on() {
      return () => undefined;
    },
    logger: { info() {}, warn() {}, error() {} },
  } as unknown as PluginContext;
}

function fixture(embedding?: EmbeddingService) {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-conflict-'));
  let clock = 1_800_000_000_000;
  const runtime = createMemoryRuntime(context(root, embedding));
  const admin = new MemoryAdminService(runtime, () => clock);
  return {
    root,
    runtime,
    admin,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    reload: () => new MemoryAdminService(createMemoryRuntime(context(root, embedding)), () => clock),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function isCode(code: string, status?: number) {
  return (error: unknown) =>
    error instanceof MemoryRuntimeError && error.code === code && (status === undefined || error.status === status);
}

test('冲突清单与 keep_a/keep_b/dismiss：撤回落败方并清理引用，重载后保持', async () => {
  const f = fixture();
  try {
    const a = await f.admin.create('default', { text: '偏好中文', confidence: 0.6 });
    const b = await f.admin.create('default', { text: '偏好英文', pinned: true, confidence: 0.9, conflictsWith: [a.id] });
    const c = await f.admin.create('default', { text: '偏好日文', conflictsWith: [b.id] });
    const listed = f.admin.listConflicts('default');
    assert.equal(listed.count, 2);
    assert.deepEqual(listed.conflicts.map((item) => item.id).sort(), [`${a.id}:${b.id}`, `${b.id}:${c.id}`].sort());
    assert.ok(listed.conflicts.every((item) => item.a.status === 'active' && item.b.status === 'active'));
    assert.equal(f.admin.listConflicts('tenant-b').count, 0);

    const dismissed = await f.admin.resolveConflict('default', { aId: a.id, bId: b.id, action: 'dismiss' });
    assert.equal(dismissed.action, 'dismiss');
    assert.deepEqual(dismissed.a.conflictsWith, []);
    assert.deepEqual(dismissed.b.conflictsWith, [c.id]);
    assert.equal(dismissed.a.status, 'active');
    assert.equal(dismissed.b.status, 'active');
    assert.equal(dismissed.stats.active, 3);
    assert.equal(f.admin.listConflicts('default').count, 1);

    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: a.id, bId: b.id, action: 'dismiss' }),
      isCode('MEMORY_CONFLICT_NOT_FOUND', 409),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: a.id, bId: c.id, action: 'keep_a' }),
      isCode('MEMORY_CONFLICT_NOT_FOUND', 409),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: a.id, bId: b.id, action: 'delete_all' }),
      isCode('MEMORY_INVALID_CONFLICT_ACTION', 400),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: a.id, bId: a.id, action: 'keep_a' }),
      isCode('MEMORY_INVALID_CONFLICT_ACTION', 400),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: a.id, bId: 'missing', action: 'keep_a' }),
      isCode('MEMORY_NOT_FOUND', 404),
    );

    const kept = await f.admin.resolveConflict('default', { aId: c.id, bId: b.id, action: 'keep_a' });
    assert.equal(kept.action, 'keep_a');
    assert.equal(kept.survivorId, c.id);
    assert.equal(kept.retiredId, b.id);
    assert.equal(kept.a.status, 'active');
    assert.equal(kept.b.status, 'revoked');
    assert.equal(kept.b.revokedAt, f.now());
    assert.deepEqual(kept.a.conflictsWith, []);
    assert.deepEqual(kept.b.conflictsWith, []);
    assert.equal(kept.stats.total, 3);
    assert.equal(kept.stats.active, 2);
    assert.equal(kept.stats.revoked, 1);
    assert.equal(f.admin.listConflicts('default').count, 0);

    const d = await f.admin.create('default', { text: '方案一' });
    const e = await f.admin.create('default', { text: '方案二', conflictsWith: [d.id] });
    const keepB = await f.admin.resolveConflict('default', { aId: d.id, bId: e.id, action: 'keep_b' });
    assert.equal(keepB.survivorId, e.id);
    assert.equal(keepB.retiredId, d.id);
    assert.equal(keepB.a.status, 'revoked');
    assert.equal(keepB.b.status, 'active');

    const reloaded = f.reload();
    assert.equal(reloaded.listConflicts('default').count, 0);
    assert.equal(reloaded.list('default').facts.find((fact) => fact.id === b.id)?.status, 'revoked');
    assert.equal(reloaded.list('default').facts.find((fact) => fact.id === d.id)?.status, 'revoked');
    assert.equal(reloaded.list('default').facts.find((fact) => fact.id === e.id)?.status, 'active');
  } finally {
    f.cleanup();
  }
});

test('冲突 merge：合并正文/置信度/置顶/有效期，转移其余冲突引用并清理落败方向量', async () => {
  const embedding: EmbeddingService = {
    model: 'fixture-embed',
    async embed(text: string) {
      return [text.length, 2];
    },
  };
  const f = fixture(embedding);
  try {
    const x = await f.admin.create('default', { text: '喜欢咖啡', confidence: 0.5, expiresAt: f.now() + 10_000 });
    f.advance(1_000);
    const y = await f.admin.create('default', {
      text: '喜欢茶',
      confidence: 0.9,
      pinned: true,
      expiresAt: f.now() + 50_000,
      conflictsWith: [x.id],
    });
    f.advance(1_000);
    const z = await f.admin.create('default', { text: '无关偏好', conflictsWith: [y.id] });
    const w = await f.admin.create('default', { text: '另一偏好', conflictsWith: [x.id] });
    assert.equal(f.admin.listConflicts('default').count, 3);

    const merged = await f.admin.resolveConflict('default', {
      aId: x.id,
      bId: y.id,
      action: 'merge',
      text: '喜欢咖啡和茶',
    });
    assert.equal(merged.survivorId, x.id);
    assert.equal(merged.retiredId, y.id);
    assert.equal(merged.a.text, '喜欢咖啡和茶');
    assert.equal(merged.a.confidence, 0.9);
    assert.equal(merged.a.pinned, true);
    assert.equal(merged.a.expiresAt, y.expiresAt);
    assert.equal(merged.a.revokedAt, undefined);
    assert.equal(merged.a.ts, f.now());
    assert.equal(merged.b.status, 'revoked');
    assert.equal(merged.b.text, '喜欢茶');
    assert.deepEqual(merged.b.conflictsWith, []);
    assert.deepEqual([...merged.a.conflictsWith].sort(), [z.id, w.id].sort());
    assert.deepEqual(f.admin.list('default').facts.find((fact) => fact.id === z.id)?.conflictsWith, [x.id]);
    assert.deepEqual(f.runtime.vectors[x.id], ['喜欢咖啡和茶'.length, 2]);
    assert.equal(f.runtime.vectors[y.id], undefined);
    assert.equal(merged.stats.revoked, 1);
    assert.equal(merged.stats.active, 3);
    const remaining = f.admin.listConflicts('default');
    assert.equal(remaining.count, 2);
    assert.ok(remaining.conflicts.every((item) => item.a.id === x.id || item.b.id === x.id));

    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: x.id, bId: z.id, action: 'merge' }),
      isCode('MEMORY_INVALID_MERGE_TEXT', 400),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: x.id, bId: z.id, action: 'merge', text: '   ' }),
      isCode('MEMORY_INVALID_MERGE_TEXT', 400),
    );
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: x.id, bId: z.id, action: 'merge', text: 'password=secret' }),
      isCode('MEMORY_SENSITIVE', 422),
    );
    assert.equal(f.admin.list('default').facts.find((fact) => fact.id === x.id)?.text, '喜欢咖啡和茶');

    const reloaded = f.reload();
    const persistedX = reloaded.list('default').facts.find((fact) => fact.id === x.id);
    assert.equal(persistedX?.text, '喜欢咖啡和茶');
    assert.equal(persistedX?.pinned, true);
    assert.equal(reloaded.list('default').facts.find((fact) => fact.id === y.id)?.status, 'revoked');
    assert.equal(reloaded.listConflicts('default').count, 2);
  } finally {
    f.cleanup();
  }
});

test('冲突 HTTP：读权限/写权限、状态码、租户隔离与持久化失败整笔回滚', async () => {
  const f = fixture();
  try {
    const handlers = new Map<string, (req: any, res: any) => unknown>();
    const app = {
      get: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`GET ${path}`, handler),
      post: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`POST ${path}`, handler),
      patch: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PATCH ${path}`, handler),
      delete: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`DELETE ${path}`, handler),
      put: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PUT ${path}`, handler),
    } as unknown as Express;
    registerMemoryRoutes(app, { memory: f.admin } as unknown as RouteDeps);
    const call = async (key: string, req: Record<string, unknown>) => {
      const handler = handlers.get(key);
      assert.ok(handler);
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
      };
      await handler({ params: {}, query: {}, body: {}, tenantId: 'default', ...req }, res);
      return state;
    };
    const a = await f.admin.create('default', { text: '路由方案甲' });
    const b = await f.admin.create('default', { text: '路由方案乙', conflictsWith: [a.id] });

    const listed = await call('GET /api/memory/conflicts', {});
    assert.equal(listed.status, 200);
    assert.equal(listed.body.count, 1);
    const emptyTenant = await call('GET /api/memory/conflicts', { tenantId: 'tenant-b' });
    assert.equal(emptyTenant.body.count, 0);

    const denied = await call('POST /api/memory/conflicts/resolve', {
      body: { aId: a.id, bId: b.id, action: 'dismiss' },
      apiRole: 'readonly',
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'USER_AUTHORIZATION_REQUIRED');

    const dismissed = await call('POST /api/memory/conflicts/resolve', {
      body: { aId: a.id, bId: b.id, action: 'dismiss' },
    });
    assert.equal(dismissed.status, 200);
    assert.equal(dismissed.body.action, 'dismiss');
    assert.equal(dismissed.body.stats.total, 2);
    const repeated = await call('POST /api/memory/conflicts/resolve', {
      body: { aId: a.id, bId: b.id, action: 'dismiss' },
    });
    assert.equal(repeated.status, 409);
    assert.equal(repeated.body.code, 'MEMORY_CONFLICT_NOT_FOUND');
    const invalid = await call('POST /api/memory/conflicts/resolve', { body: { aId: a.id, bId: b.id, action: 'nope' } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'MEMORY_INVALID_CONFLICT_ACTION');

    const c = await f.admin.create('default', { text: '回滚方案甲' });
    const d = await f.admin.create('default', { text: '回滚方案乙', conflictsWith: [c.id] });
    const memoryFile = join(f.root, 'memory.json');
    rmSync(memoryFile);
    mkdirSync(memoryFile);
    await assert.rejects(
      () => f.admin.resolveConflict('default', { aId: c.id, bId: d.id, action: 'keep_a' }),
      isCode('MEMORY_PERSIST_FAILED', 500),
    );
    const after = f.admin.list('default').facts;
    assert.equal(after.find((fact) => fact.id === c.id)?.status, 'active');
    assert.equal(after.find((fact) => fact.id === d.id)?.status, 'active');
    assert.equal(f.admin.listConflicts('default').count, 1);
  } finally {
    f.cleanup();
  }
});
