/** 长期记忆导入导出：版本/校验和、租户往返、冲突预览与策略、Mem0 兼容、配额与回滚、HTTP 边界。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { MEMORY_BUNDLE_FORMAT, MEMORY_BUNDLE_VERSION, canonicalJson, sha256Hex } from '../../core/memory/io-format';
import type { MemoryExportBlock, MemoryExportFact } from '../../core/memory/io-types';
import { buildFact } from '../../core/memory/schema';
import { MemoryRuntimeError, createMemoryRuntime, type EmbeddingService } from '../../core/memory/runtime';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

const NOW = 1_800_000_000_000;

function memoryContext(dataDir: string, embedding?: EmbeddingService): PluginContext {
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
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-io-'));
  let clock = NOW;
  const runtime = createMemoryRuntime(memoryContext(root, embedding));
  const admin = new MemoryAdminService(runtime, () => clock);
  return {
    root,
    runtime,
    admin,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    reload: () => new MemoryAdminService(createMemoryRuntime(memoryContext(root, embedding)), () => clock),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function makeBundle(
  facts: MemoryExportFact[],
  blocks: MemoryExportBlock[] = [],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const payload = {
    format: MEMORY_BUNDLE_FORMAT,
    version: MEMORY_BUNDLE_VERSION,
    exportedAt: NOW,
    facts,
    blocks,
  };
  return { ...payload, ...extra, integrity: { algorithm: 'sha256', digest: sha256Hex(canonicalJson(payload)) } };
}

function factOf(id: string, text: string, patch: Partial<MemoryExportFact> = {}): MemoryExportFact {
  return {
    id,
    text,
    ts: NOW - 1_000,
    source: 'user',
    confidence: 0.8,
    conflictsWith: [],
    pinned: false,
    ...patch,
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
    const state: { status: number; body: unknown; headers: Record<string, string> } = { status: 200, body: undefined, headers: {} };
    const res = {
      status(code: number) {
        state.status = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
      send(body: unknown) {
        state.body = body;
        return res;
      },
      setHeader(name: string, value: string) {
        state.headers[name.toLowerCase()] = value;
        return res;
      },
    };
    await handler({ params: {}, query: {}, body: {}, tenantId: 'default', ...req }, res);
    return state;
  };
}

test('导出包带版本/SHA-256/时间与 Markdown，可跨租户完整往返恢复并持久化', async () => {
  const f = fixture();
  try {
    const first = await f.admin.create('default', {
      text: '用户偏好中文结论',
      pinned: true,
      confidence: 0.9,
      expiresAt: f.now() + 60_000,
    });
    const second = await f.admin.create('default', {
      text: '旧偏好英文结论',
      source: 'import',
      conflictsWith: [first.id],
    });
    f.admin.setBlock('default', 'prefs', '回复中文，结论先行');

    const exported = f.admin.exportMemory('default', 'json');
    assert.equal(exported.format, 'json');
    assert.equal(exported.contentType, 'application/json; charset=utf-8');
    assert.equal(exported.filename, 'maharness-memory-2027-01-15.json');
    const bundle = JSON.parse(exported.content) as {
      format: string;
      version: number;
      facts: MemoryExportFact[];
      blocks: MemoryExportBlock[];
      integrity: { algorithm: string; digest: string };
    };
    assert.equal(bundle.format, MEMORY_BUNDLE_FORMAT);
    assert.equal(bundle.version, 1);
    assert.equal(bundle.integrity.algorithm, 'sha256');
    assert.match(bundle.integrity.digest, /^[0-9a-f]{64}$/);
    assert.equal(bundle.facts.length, 2);
    assert.equal(bundle.blocks.length, 1);
    const exportedSecond = bundle.facts.find((fact) => fact.id === second.id);
    assert.deepEqual(exportedSecond?.conflictsWith, [first.id]);
    assert.equal(exportedSecond?.source, 'import');
    assert.equal('tenantId' in (exportedSecond as object), false);

    const markdown = f.admin.exportMemory('default', 'markdown');
    assert.equal(markdown.contentType, 'text/markdown; charset=utf-8');
    assert.equal(markdown.filename, 'maharness-memory-2027-01-15.md');
    assert.match(markdown.content, /^# Maharness Memory Export/);
    assert.match(markdown.content, /## 核心记忆块/);
    assert.match(markdown.content, /prefs/);
    assert.match(markdown.content, /用户偏好中文结论/);
    assert.throws(
      () => f.admin.exportMemory('default', 'xml'),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_INVALID_EXPORT_FORMAT',
    );

    const preview = f.admin.previewImport('tenant-b', bundle);
    assert.equal(preview.counts.factsTotal, 2);
    assert.equal(preview.counts.blocksTotal, 1);
    assert.equal(preview.counts.add, 3);
    assert.deepEqual([...new Set(preview.items.map((item) => item.kind))].sort(), ['block_new', 'new']);
    const result = await f.admin.importMemory('tenant-b', bundle);
    assert.equal(result.summary.added, 2);
    assert.equal(result.summary.blocksAdded, 1);
    assert.equal(result.stats.total, 2);
    assert.equal(result.stats.blocks, 1);
    assert.equal(f.admin.list('default').stats.total, 2);

    const targetFacts = f.admin.list('tenant-b').facts;
    const restoredFirst = targetFacts.find((fact) => fact.id === first.id);
    const restoredSecond = targetFacts.find((fact) => fact.id === second.id);
    assert.equal(restoredFirst?.pinned, true);
    assert.equal(restoredFirst?.expiresAt, f.now() + 60_000);
    assert.deepEqual(restoredFirst?.conflictsWith, [second.id]);
    assert.deepEqual(restoredSecond?.conflictsWith, [first.id]);
    assert.equal(f.admin.listBlocks('tenant-b')[0]?.content, '回复中文，结论先行');

    const reloaded = f.reload();
    assert.equal(reloaded.list('tenant-b').stats.total, 2);
    assert.equal(reloaded.listBlocks('tenant-b')[0]?.content, '回复中文，结论先行');
    assert.equal(reloaded.listConflicts('tenant-b').count, 1);
  } finally {
    f.cleanup();
  }
});

test('导入预览：merge 默认策略处理相同内容/ID 冲突/块冲突，并保留冲突声明', async () => {
  const f = fixture();
  try {
    const existing = await f.admin.create('default', { text: '实验报告结论先行', confidence: 0.6 });
    const duplicate = await f.admin.create('default', { text: '回复使用中文', confidence: 0.5 });
    f.admin.setBlock('default', 'prefs', '旧的偏好内容');

    const bundle = makeBundle(
      [
        factOf('new-1', '新导入事实', { conflictsWith: [existing.id] }),
        factOf('incoming-dup', '  回复使用中文  ', { ts: NOW + 5_000, confidence: 0.95, pinned: true, source: 'import' }),
        factOf(existing.id, '旧版实验报告用英文', { ts: NOW - 3_000, confidence: 0.4, source: 'agent' }),
        factOf('expired-old', '旧的过期记忆', { ts: NOW - 5_000, expiresAt: NOW - 10 }),
      ],
      [
        { name: 'prefs', content: '新的偏好内容', ts: NOW },
        { name: 'newblock', content: '新的核心块', ts: NOW },
      ],
    );
    const preview = f.admin.previewImport('default', bundle, { strategy: 'merge' });
    assert.equal(preview.strategy, 'merge');
    const byKey = new Map(preview.items.map((item) => [item.key, item]));
    assert.equal(byKey.get('new-1')?.kind, 'new_conflict');
    assert.equal(byKey.get('new-1')?.action, 'add');
    const duplicateItem = byKey.get('incoming-dup');
    assert.equal(duplicateItem?.kind, 'duplicate_text');
    assert.equal(duplicateItem?.action, 'merge_into_existing');
    assert.ok(duplicateItem?.existing && typeof duplicateItem.existing === 'object');
    assert.equal((duplicateItem.existing as { id: string }).id, duplicate.id);
    assert.equal(byKey.get(existing.id)?.kind, 'id_conflict');
    assert.equal(byKey.get(existing.id)?.action, 'add_as_copy');
    assert.equal(byKey.get('block:prefs')?.kind, 'block_conflict');
    assert.equal(byKey.get('block:prefs')?.action, 'skip');
    assert.equal(byKey.get('block:newblock')?.action, 'add');
    assert.equal(preview.counts.add, 3);
    assert.equal(preview.counts.copy, 1);
    assert.equal(preview.counts.merge, 1);
    assert.equal(preview.counts.skip, 1);
    assert.equal(preview.counts.conflicts, 4);
    assert.deepEqual(preview.quota, {
      factsBefore: 2,
      factsAfter: 5,
      factLimit: 200,
      blocksBefore: 1,
      blocksAfter: 2,
      blockLimit: 32,
      exceeded: false,
    });

    const applied = await f.admin.importMemory('default', bundle, { strategy: 'merge' });
    assert.equal(applied.summary.added, 3);
    assert.equal(applied.summary.merged, 1);
    assert.equal(applied.summary.skipped, 1);
    assert.equal(applied.summary.blocksAdded, 1);
    const facts = f.admin.list('default').facts;
    assert.equal(facts.length, 5);
    const merged = f.admin.list('default', { q: '回复使用中文' }).facts[0];
    assert.equal(merged?.id, duplicate.id);
    assert.equal(merged?.pinned, true);
    assert.equal(merged?.confidence, 0.95);
    assert.equal(merged?.ts, NOW + 5_000);
    const original = f.admin.list('default', { q: '实验报告结论先行' }).facts[0];
    assert.equal(original?.id, existing.id);
    assert.equal(original?.text, '实验报告结论先行');
    const copy = facts.find((fact) => fact.text === '旧版实验报告用英文');
    assert.ok(copy && copy.id !== existing.id);
    const linked = facts.find((fact) => fact.id === 'new-1');
    assert.deepEqual(linked?.conflictsWith, [existing.id]);
    assert.deepEqual(f.admin.list('default', { q: '实验报告结论先行' }).facts[0]?.conflictsWith, ['new-1']);
    assert.equal(f.admin.listBlocks('default').find((block) => block.name === 'prefs')?.content, '旧的偏好内容');
    assert.equal(f.admin.listBlocks('default').find((block) => block.name === 'newblock')?.content, '新的核心块');
    assert.equal(f.reload().list('default').stats.total, 5);
  } finally {
    f.cleanup();
  }
});

test('导入策略与逐项决策：overwrite 覆盖现有、skip 保留、非法决策拒绝并校验完整性', async () => {
  const f = fixture();
  try {
    const existing = await f.admin.create('default', { text: '旧偏好', pinned: false, confidence: 0.5 });
    f.admin.setBlock('default', 'prefs', '旧内容');
    const bundle = makeBundle(
      [factOf(existing.id, '新偏好', { source: 'agent', confidence: 0.9, pinned: true })],
      [{ name: 'prefs', content: '新内容', ts: NOW + 100 }],
    );

    const overwrite = f.admin.previewImport('default', bundle, { strategy: 'overwrite' });
    assert.equal(overwrite.items[0]?.action, 'replace');
    assert.equal(overwrite.items[1]?.action, 'replace');
    const appliedOverwrite = await f.admin.importMemory('default', bundle, { strategy: 'overwrite' });
    assert.equal(appliedOverwrite.summary.replaced, 1);
    assert.equal(appliedOverwrite.summary.blocksReplaced, 1);
    assert.equal(f.admin.list('default').facts[0]?.text, '新偏好');
    assert.equal(f.admin.list('default').facts[0]?.confidence, 0.9);
    assert.equal(f.admin.listBlocks('default')[0]?.content, '新内容');

    const skipApplied = await f.admin.importMemory('default', bundle, { strategy: 'skip' });
    assert.equal(skipApplied.summary.replaced, 0);
    assert.equal(skipApplied.summary.skipped, 2);
    assert.equal(f.admin.listBlocks('default')[0]?.content, '新内容');

    assert.throws(
      () => f.admin.previewImport('default', bundle, { strategy: 'bogus' }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_INVALID_STRATEGY',
    );
    assert.throws(
      () => f.admin.previewImport('default', bundle, { resolutions: { [existing.id]: 'add' } }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_INVALID_RESOLUTION',
    );
    const conflictBundle = makeBundle([factOf(existing.id, '另一次修改', { source: 'import' })]);
    assert.equal(
      f.admin.previewImport('default', conflictBundle, { resolutions: { [existing.id]: 'replace' } }).items[0]?.action,
      'replace',
    );
    assert.equal(f.admin.previewImport('default', conflictBundle, { resolutions: { [existing.id]: 'skip' } }).items[0]?.action, 'skip');

    const tampered = makeBundle([factOf('t-1', '被篡改')]);
    const facts = tampered.facts as [MemoryExportFact];
    facts[0].text = '篡改后的内容';
    assert.throws(
      () => f.admin.previewImport('default', tampered),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_CHECKSUM_MISMATCH',
    );
    assert.throws(
      () => f.admin.previewImport('default', '{broken'),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_INVALID',
    );
    assert.throws(
      () => f.admin.previewImport('default', { format: 'other.tool', memories: [] }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_UNSUPPORTED_FORMAT',
    );
    assert.throws(
      () => f.admin.previewImport('default', { format: MEMORY_BUNDLE_FORMAT, version: 99, facts: [], blocks: [] }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_UNSUPPORTED_VERSION',
    );
    assert.throws(
      () => f.admin.previewImport('default', makeBundle([factOf('secret-1', 'api_key=sk-live-secret')])),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_SENSITIVE' && error.status === 422,
    );
    const tooMany = Array.from({ length: 201 }, (_, index) => factOf(`bulk-${index}`, `批量 ${index}`));
    assert.throws(
      () => f.admin.previewImport('default', makeBundle(tooMany)),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_TOO_LARGE',
    );
  } finally {
    f.cleanup();
  }
});

test('Mem0 兼容导入：忽略无效/重复行、内容派生 ID 幂等合并、覆盖预取向量与配额保护', async () => {
  const embedding: EmbeddingService = {
    model: 'fixture-embed',
    async embed(text: string) {
      return [text.length, 1];
    },
  };
  const f = fixture(embedding);
  try {
    const external = {
      results: [
        { memory: '喜欢喝美式咖啡', created_at: '2026-01-02T03:04:05Z', confidence: 0.7 },
        { memory: '  喜欢喝美式咖啡  ', created_at: '2026-01-03T03:04:05Z' },
        { content: '用中文回复实验报告', created_at: '2026-01-04T00:00:00Z' },
        { foo: 'bar' },
      ],
    };
    const preview = f.admin.previewImport('mem0-tenant', external);
    assert.equal(preview.format, 'mem0');
    assert.equal(preview.version, 0);
    assert.equal(preview.counts.factsTotal, 2);
    assert.equal(preview.counts.blocksTotal, 0);
    assert.match(preview.warnings[0] ?? '', /已忽略 2 条/);
    assert.ok(preview.items.every((item) => item.key.startsWith('import-')));
    const firstItem = preview.items[0];
    assert.ok(firstItem);
    const incoming = firstItem.incoming as MemoryExportFact;
    assert.equal(incoming.ts, Date.parse('2026-01-02T03:04:05Z'));
    assert.equal(incoming.source, 'import');

    const first = await f.admin.importMemory('mem0-tenant', external);
    assert.equal(first.summary.added, 2);
    assert.equal(first.stats.total, 2);
    const vectors = Object.entries(f.runtime.vectors).filter(([id]) => id.startsWith('import-'));
    assert.equal(vectors.length, 2);

    const again = await f.admin.importMemory('mem0-tenant', external);
    assert.equal(again.summary.added, 0);
    assert.equal(again.summary.merged, 0);
    assert.equal(again.summary.skipped, 2);
    assert.equal(again.stats.total, 2);
    assert.throws(
      () => f.admin.previewImport('mem0-tenant', { results: [{ foo: 'bar' }] }),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_IMPORT_EMPTY',
    );

    for (let index = 1; index < 200; index++) {
      f.runtime.facts.push(buildFact(`filler-${index}`, `填充 ${index}`, NOW, { tenantId: 'quota-tenant' }));
    }
    f.runtime.facts.push(buildFact('filler-last', '填充最后', NOW, { tenantId: 'quota-tenant' }));
    f.runtime.persist();
    const overflowBundle = { memories: ['超额的记忆一', '超额的记忆二'] };
    const quotaPreview = f.admin.previewImport('quota-tenant', overflowBundle);
    assert.equal(quotaPreview.quota.exceeded, true);
    assert.equal(quotaPreview.quota.factsAfter, 202);
    const before = f.admin.list('quota-tenant').stats.total;
    await assert.rejects(
      () => f.admin.importMemory('quota-tenant', overflowBundle),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_LIMIT_REACHED' && error.status === 409,
    );
    assert.equal(f.admin.list('quota-tenant').stats.total, before);
  } finally {
    f.cleanup();
  }
});

test('主记忆文件不可写时导入整笔回滚，HTTP 端点按契约返回头/状态并隔离租户', async () => {
  const f = fixture();
  try {
    const call = mountRoutes(f.admin);
    const created = await call('POST /api/memory/facts', { body: { text: '路由创建的记忆', pinned: true } });
    const factId = (created.body as { fact: { id: string } }).fact.id;
    await call('PUT /api/memory/blocks/:name', { params: { name: 'prefs' }, body: { content: '中文优先' } });

    const exported = await call('GET /api/memory/export', {});
    assert.equal(exported.status, 200);
    assert.equal(exported.headers['content-type'], 'application/json; charset=utf-8');
    assert.match(exported.headers['content-disposition'] ?? '', /attachment; filename="maharness-memory-2027-01-15\.json"/);
    const bundle = JSON.parse(String(exported.body)) as Record<string, unknown>;
    assert.equal(bundle.format, MEMORY_BUNDLE_FORMAT);
    const markdown = await call('GET /api/memory/export', { query: { format: 'markdown' } });
    assert.equal(markdown.status, 200);
    assert.equal(markdown.headers['content-type'], 'text/markdown; charset=utf-8');
    assert.match(String(markdown.body), /路由创建的记忆/);
    const readonlyExport = await call('GET /api/memory/export', { apiRole: 'readonly' });
    assert.equal(readonlyExport.status, 200);
    const badFormat = await call('GET /api/memory/export', { query: { format: 'xml' } });
    assert.equal(badFormat.status, 400);
    assert.equal((badFormat.body as { code: string }).code, 'MEMORY_INVALID_EXPORT_FORMAT');

    const deniedPreview = await call('POST /api/memory/import/preview', {
      body: { bundle },
      apiRole: 'readonly',
    });
    assert.equal(deniedPreview.status, 403);
    assert.equal((deniedPreview.body as { code: string }).code, 'USER_AUTHORIZATION_REQUIRED');

    const preview = await call('POST /api/memory/import/preview', {
      tenantId: 'tenant-b',
      body: { bundle, strategy: 'merge' },
    });
    assert.equal(preview.status, 200);
    assert.equal((preview.body as { counts: { add: number } }).counts.add, 2);
    const imported = await call('POST /api/memory/import', { tenantId: 'tenant-b', body: { bundle } });
    assert.equal(imported.status, 200);
    assert.equal((imported.body as { stats: { total: number } }).stats.total, 1);
    const otherExport = await call('GET /api/memory/export', { tenantId: 'tenant-b' });
    const otherBundle = JSON.parse(String(otherExport.body)) as { facts: MemoryExportFact[] };
    assert.equal(otherBundle.facts.length, 1);
    assert.equal(otherBundle.facts[0]?.id, factId);
    const defaultFacts = (await call('GET /api/memory', {})).body as { facts: { id: string }[] };
    assert.equal(defaultFacts.facts.length, 1);

    const blocked = await call('POST /api/memory/import/preview', {
      body: { bundle: { ...bundle, facts: [] } },
    });
    assert.equal(blocked.status, 400);
    assert.equal((blocked.body as { code: string }).code, 'MEMORY_IMPORT_CHECKSUM_MISMATCH');

    const beforeFacts = f.runtime.facts.length;
    const beforeBlocks = JSON.stringify(f.runtime.blocks);
    const memoryFile = join(f.root, 'memory.json');
    rmSync(memoryFile);
    mkdirSync(memoryFile);
    const extraBundle = makeBundle([factOf('rollback-1', '必须回滚的导入')], [{ name: 'rollback', content: '块', ts: NOW }]);
    await assert.rejects(
      () => f.admin.importMemory('default', extraBundle),
      (error: unknown) => error instanceof MemoryRuntimeError && error.code === 'MEMORY_PERSIST_FAILED',
    );
    assert.equal(f.runtime.facts.length, beforeFacts);
    assert.equal(JSON.stringify(f.runtime.blocks), beforeBlocks);
    assert.equal(
      f.admin.list('default').facts.some((fact) => fact.id === 'rollback-1'),
      false,
    );
  } finally {
    f.cleanup();
  }
});
