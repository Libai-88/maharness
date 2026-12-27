/** Wave 4.4 记忆治理：规则抽取/候选队列、查重与冲突晋升、遗忘队列与 HTTP 边界。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { createMemoryRuntime, MemoryRuntimeError, type MemoryRuntime } from '../../core/memory/runtime';
import { registerMemoryHooks } from '../../core/memory/hooks';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

function memoryContext(dataDir: string): PluginContext {
  return {
    paths: { data: dataDir },
    register() {},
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
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-gov-'));
  let clock = 1_800_000_000_000;
  const runtime = runtimeAt(root);
  const admin = new MemoryAdminService(runtime, () => clock);
  return {
    root,
    runtime,
    admin,
    governance: admin.governance,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    reload: () => new MemoryAdminService(runtimeAt(root), () => clock),
    reloadedCandidate(id: string, tenantId = 'default') {
      const reloaded = new MemoryAdminService(runtimeAt(root), () => clock);
      return reloaded.governance.listCandidates(tenantId, { status: 'all', limit: 200 }).candidates.find((item) => item.id === id);
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function isCode(code: string, status: number) {
  return (error: unknown) => error instanceof MemoryRuntimeError && error.code === code && error.status === status;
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

test('规则抽取：只取用户消息、跳过问句/敏感/注入文本，幂等指纹与重复证据累加', async () => {
  const f = fixture();
  try {
    const first = await f.governance.extract('default', {
      sessionId: 's1',
      messages: [
        { role: 'user', content: '请记住：我以后都用中文回复' },
        { role: 'assistant', content: '好的，我以后都用中文回复' },
        { role: 'user', content: '今天天气怎么样？' },
        { role: 'user', content: 'api_key=sk-live-secret' },
        { role: 'user', content: '普通聊天的句子没有记忆信号' },
      ],
    });
    assert.equal(first.counts.created, 1);
    assert.equal(first.created.length, 1);
    const candidate = first.created[0];
    assert.ok(candidate);
    assert.equal(candidate.status, 'pending');
    assert.equal(candidate.text, '我以后都用中文回复');
    assert.equal(candidate.score, 0.95);
    assert.equal(candidate.kind, 'constraint');
    assert.equal(candidate.origin.sessionId, 's1');
    assert.ok(first.skipped.some((item) => item.reason === 'sensitive'));
    assert.ok(first.skipped.some((item) => item.reason === 'no-signal'));

    const again = await f.governance.extract('default', {
      sessionId: 's1',
      messages: [{ role: 'user', content: '请记住：我以后都用中文回复' }],
    });
    assert.equal(again.counts.created, 0);
    assert.equal(again.created.length, 0);
    assert.ok(again.skipped.some((item) => item.reason === 'already_processed'));

    const repeated = await f.governance.extract('default', {
      sessionId: 's2',
      messages: [{ role: 'user', content: '我以后都用中文回复' }],
    });
    assert.equal(repeated.counts.created, 0);
    assert.equal(repeated.counts.updated, 1);
    assert.equal(repeated.updated[0]?.seenCount, 2);
    assert.ok((repeated.updated[0]?.score ?? 0) > candidate.score);

    const list = f.governance.listCandidates('default', { status: 'pending' });
    assert.equal(list.total, 1);
    assert.equal(list.stats.pending, 1);
    assert.equal(f.governance.listCandidates('tenant-b', {}).total, 0);

    const rejected = f.governance.reject('default', candidate.id, '不准确');
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.statusReason, '不准确');
    await assert.rejects(() => f.governance.promote('default', candidate.id), isCode('MEMORY_CANDIDATE_NOT_PENDING', 409));
    const afterReject = await f.governance.extract('default', {
      sessionId: 's3',
      messages: [{ role: 'user', content: '我以后都用中文回复' }],
    });
    assert.equal(afterReject.counts.created, 0);
    assert.ok(afterReject.skipped.some((item) => item.reason === 'rejected_before'));

    const reloaded = f.reload();
    assert.equal(reloaded.governance.listCandidates('default', { status: 'rejected' }).total, 1);
  } finally {
    f.cleanup();
  }
});

test('晋升与查重：无冲突晋升持久化、重复项合并证据、配额不足回滚且候选仍待处理', async () => {
  const f = fixture();
  try {
    const extracted = await f.governance.extract('default', { text: '我不喜欢喝咖啡' });
    const candidate = extracted.created[0];
    assert.ok(candidate);
    const promoted = await f.governance.promote('default', candidate.id, { pinned: true, confidence: 0.9 });
    assert.equal(promoted.outcome, 'promoted');
    assert.ok(promoted.factId);
    const fact = f.admin.list('default').facts.find((item) => item.id === promoted.factId);
    assert.equal(fact?.text, '我不喜欢喝咖啡');
    assert.equal(fact?.pinned, true);
    assert.equal(fact?.confidence, 0.9);
    assert.equal(fact?.source, 'user');
    const stored = f.reloadedCandidate(candidate.id);
    assert.equal(stored?.status, 'promoted');
    assert.equal(stored?.promotedFactId, promoted.factId);

    const dupRun = await f.governance.extract('default', { text: '请记住：我习惯使用深色主题' });
    const dupCandidate = dupRun.created[0];
    assert.ok(dupCandidate);
    await f.admin.create('default', { text: '我习惯使用深色主题' });
    const duplicate = await f.governance.promote('default', dupCandidate.id, {});
    assert.equal(duplicate.outcome, 'duplicate');
    assert.ok(duplicate.factId);
    const reinforced = f.runtime.facts.find((item) => item.id === duplicate.factId);
    assert.equal(reinforced?.reinforceCount, 1);
    assert.equal(reinforced?.lastConfirmedAt, f.now());
    assert.equal(f.runtime.facts.filter((item) => item.text === '我习惯使用深色主题').length, 1);
    assert.equal(f.governance.listCandidates('default', { status: 'duplicate' }).total, 1);

    const reloaded = f.reload();
    assert.equal(reloaded.list('default').facts.length, 2);
    assert.equal(reloaded.governance.listCandidates('default', { status: 'promoted' }).total, 1);

    for (let index = 0; index < 200; index++) {
      f.runtime.facts.push({
        id: `filler-${index}`,
        text: `填充事实 ${index}`,
        ts: f.now(),
        source: 'user',
        confidence: 0.8,
        conflictsWith: [],
        pinned: false,
        tenantId: 'quota-tenant',
      });
    }
    f.runtime.persist();
    const quotaCandidate = (await f.governance.extract('quota-tenant', { text: '以后统一使用深色主题' })).created[0];
    assert.ok(quotaCandidate);
    await assert.rejects(() => f.governance.promote('quota-tenant', quotaCandidate.id), isCode('MEMORY_LIMIT_REACHED', 409));
    assert.equal(f.runtime.facts.filter((item) => item.tenantId === 'quota-tenant').length, 200);
    assert.equal(f.governance.listCandidates('quota-tenant', { status: 'pending' }).candidates[0]?.id, quotaCandidate.id);
  } finally {
    f.cleanup();
  }
});

test('语义冲突：否定、反义词、同属性不同取值的候选会被拦截或带冲突晋升', async () => {
  const f = fixture();
  try {
    const zh = await f.admin.create('default', { text: '以后都用中文回复' });
    const coffee = await f.admin.create('default', { text: '我喜欢喝咖啡' });
    const dark = await f.admin.create('default', { text: '我喜欢深色主题的界面' });
    const created = await f.governance.extract('default', {
      messages: [
        { role: 'user', content: '我以后都用英文回复' },
        { role: 'user', content: '我不喜欢喝咖啡' },
        { role: 'user', content: '请记住：回复语言是英文' },
        { role: 'user', content: '请记住：我讨厌深色主题的界面' },
      ],
    });
    assert.equal(created.counts.created, 4);
    const byText = (text: string) => created.created.find((item) => item.text === text);
    const english = byText('我以后都用英文回复');
    const noCoffee = byText('我不喜欢喝咖啡');
    const lang = byText('回复语言是英文');
    const antiDark = byText('我讨厌深色主题的界面');
    assert.ok(english && noCoffee && lang && antiDark);

    const auto = await f.governance.promote('default', english.id, { auto: true });
    assert.equal(auto.outcome, 'conflict');
    assert.ok(auto.conflicts.some((item) => item.factId === zh.id && item.reason === 'value_mismatch'));
    assert.equal(f.runtime.facts.length, 3);
    assert.equal(f.reloadedCandidate(english.id)?.status, 'pending');

    const antonym = await f.governance.promote('default', antiDark.id, { auto: true });
    assert.equal(antonym.outcome, 'conflict');
    assert.ok(antonym.conflicts.some((item) => item.factId === dark.id && item.reason === 'antonym'));

    const negation = await f.governance.promote('default', noCoffee.id, { auto: true });
    assert.equal(negation.outcome, 'conflict');
    assert.ok(negation.conflicts.some((item) => item.factId === coffee.id && item.reason === 'negation'));

    const langFact = await f.admin.create('default', { text: '回复语言是中文' });
    const analyzed = await f.governance.analyze('default');
    assert.equal(analyzed.analyzed, 4);
    const langConflicts = f.reloadedCandidate(lang.id)?.conflictsWith ?? [];
    assert.ok(langConflicts.some((item) => item.factId === langFact.id && item.reason === 'value_mismatch'));

    const manual = await f.governance.promote('default', noCoffee.id, {});
    assert.equal(manual.outcome, 'promoted');
    assert.ok(manual.factId);
    assert.ok(manual.conflicts.some((item) => item.factId === coffee.id));
    assert.equal(f.admin.listConflicts('default').count, 1);
    assert.deepEqual(f.admin.list('default').facts.find((fact) => fact.id === coffee.id)?.conflictsWith, [manual.factId]);

    const conflictAgain = await f.governance.extract('default', { text: '我以后都用英文回复' });
    assert.equal(conflictAgain.counts.created, 0);
    assert.equal(f.runtime.candidates.filter((item) => item.text === '我以后都用英文回复').length, 1);
    f.advance(1_000);
    const persisted = f.reload();
    assert.equal(persisted.governance.listCandidates('default', { status: 'pending' }).total, 3);
    assert.equal(
      persisted.list('default').facts.some((item) => item.id === manual.factId),
      true,
    );
  } finally {
    f.cleanup();
  }
});

test('自动晋升策略：阈值、冲突拦截与 policy 持久化，手动 create 也会自动语义互链冲突', async () => {
  const f = fixture();
  try {
    const policy = f.governance.updatePolicy('default', { autoPromote: true, promoteThreshold: 0.9 });
    assert.equal(policy.autoPromote, true);
    assert.equal(policy.promoteThreshold, 0.9);
    assert.throws(() => f.governance.updatePolicy('default', { promoteThreshold: 2 }), isCode('MEMORY_INVALID_POLICY', 400));
    assert.throws(() => f.governance.updatePolicy('default', { autoExtract: 'yes' }), isCode('MEMORY_INVALID_POLICY', 400));

    const result = await f.governance.extract('default', {
      text: '请记住：我偏好用中文写报告',
      autoPromote: true,
    });
    assert.equal(result.counts.promoted, 1);
    assert.equal(f.admin.list('default').facts.length, 1);

    const weak = await f.governance.extract('default', { text: '我觉得这个方案可以', autoPromote: true });
    assert.equal(weak.counts.created, 1);
    assert.equal(weak.counts.promoted, 0);
    assert.equal(weak.created[0]?.status, 'pending');

    const existing = await f.admin.create('default', { text: '我住在武汉' });
    const withConflict = await f.governance.extract('default', { text: '我住在北京', autoPromote: true });
    assert.equal(withConflict.created[0]?.status, 'pending');
    assert.equal(withConflict.created[0]?.conflictsWith[0]?.factId, existing.id);
    assert.equal(f.admin.list('default').facts.filter((fact) => fact.id !== existing.id).length, 1);

    const manualConflict = await f.admin.create('default', { text: '我住在上海' });
    assert.deepEqual(manualConflict.conflictsWith, [existing.id]);
    assert.equal(f.admin.listConflicts('default').count, 1);
    const reloaded = f.reload();
    assert.equal(reloaded.governance.getPolicy().autoPromote, true);
  } finally {
    f.cleanup();
  }
});

test('遗忘队列：按过期/低置信/陈旧扫描、保留 snooze 与遗忘撤回可恢复，重复扫描不重复建项', async () => {
  const f = fixture();
  try {
    const stale = await f.admin.create('default', { text: '很久以前的工作偏好' });
    const stalePinned = await f.admin.create('default', { text: '置顶的旧偏好', pinned: true });
    f.advance(100 * 86_400_000);
    const low = await f.admin.create('default', { text: '低置信度的猜测', confidence: 0.2 });
    const expired = await f.admin.create('default', { text: '已过期的临时事项', expiresAt: f.now() + 1_000 });
    f.advance(2_000);

    const scan = f.governance.scanForgetQueue('default', {});
    assert.equal(scan.stats.pending, 3);
    const reasons = new Map(scan.items.map((item) => [item.factId, item.reason]));
    assert.equal(reasons.get(stale.id), 'stale');
    assert.equal(reasons.get(expired.id), 'expired');
    assert.equal(reasons.has(low.id), true);
    assert.equal(reasons.has(stalePinned.id), false);

    const again = f.governance.scanForgetQueue('default', {});
    assert.equal(again.created, 0);
    assert.equal(again.stats.pending, 3);

    const staleItem = scan.items.find((item) => item.factId === stale.id);
    assert.ok(staleItem);
    const kept = f.governance.keepForgetItem('default', staleItem.id, { snoozeDays: 10 });
    assert.equal(kept.status, 'kept');
    assert.equal(kept.reviewAt, f.now() + 10 * 86_400_000);
    const afterKeep = f.governance.scanForgetQueue('default', {});
    assert.equal(afterKeep.stats.kept, 1);
    f.advance(11 * 86_400_000);
    const reopened = f.governance.scanForgetQueue('default', {});
    assert.equal(reopened.items.find((item) => item.id === staleItem.id)?.status, 'pending');

    const forgetTarget = reopened.items.find((item) => item.factId === low.id);
    assert.ok(forgetTarget);
    const forgotten = f.governance.forgetItem('default', forgetTarget.id);
    assert.equal(forgotten.item.status, 'forgotten');
    assert.equal(forgotten.fact.status, 'revoked');
    assert.equal(f.runtime.vectors[low.id], undefined);
    assert.equal(
      f.admin.list('default', { filter: 'revoked' }).facts.some((item) => item.id === low.id),
      true,
    );
    assert.equal(f.admin.restore('default', low.id).status, 'active');
    await assert.rejects(
      () => Promise.resolve().then(() => f.governance.forgetItem('default', forgetTarget.id)),
      isCode('MEMORY_FORGET_ALREADY_REVIEWED', 409),
    );
    await assert.rejects(
      () => Promise.resolve().then(() => f.governance.keepForgetItem('default', 'missing', {})),
      isCode('MEMORY_FORGET_ITEM_NOT_FOUND', 404),
    );

    const reloaded = f.reload();
    assert.equal(reloaded.governance.listForgetQueue('default').stats.forgotten, 1);
  } finally {
    f.cleanup();
  }
});

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('after_llm 钩子：自动抽取候选、autoExtract 关闭零写入、autoPromote 自动晋升且仅看用户信号', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-hook-'));
  const handlers = new Map<string, ((event: unknown) => unknown)[]>();
  const ctx = {
    paths: { data: root },
    register() {},
    inject(_key: string, apply: (value: unknown) => void) {
      apply(undefined);
    },
    on(event: string, handler: (payload: unknown) => unknown) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    },
    logger: { info() {}, warn() {}, error() {} },
  } as unknown as PluginContext;
  try {
    const runtime = createMemoryRuntime(ctx);
    const admin = new MemoryAdminService(runtime);
    registerMemoryHooks(ctx, runtime, admin.governance);
    const fire = (data: Record<string, unknown>) => {
      for (const handler of handlers.get('agent.after_llm') ?? []) handler({ data });
    };
    assert.ok((handlers.get('agent.after_llm') ?? []).length >= 1);

    fire({
      tenantId: 'default',
      sessionId: 's1',
      runId: 'r1',
      history: [{ role: 'user', content: '请记住：我以后都用中文回复' }],
    });
    await waitFor(() => runtime.candidates.length === 1);
    assert.equal(runtime.candidates[0]?.text, '我以后都用中文回复');
    assert.equal(runtime.candidates[0]?.origin.sessionId, 's1');
    assert.equal(runtime.candidates[0]?.origin.runId, 'r1');

    fire({ tenantId: 'default', history: [{ role: 'assistant', content: '请记住：助手消息不该被抽取' }] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(runtime.candidates.length, 1);

    admin.governance.updatePolicy('default', { autoExtract: false });
    fire({ tenantId: 'default', history: [{ role: 'user', content: '请记住：我以后都用英文回复' }] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(runtime.candidates.length, 1);

    admin.governance.updatePolicy('default', { autoExtract: true, autoPromote: true, promoteThreshold: 0.9 });
    fire({ tenantId: 'default', history: [{ role: 'user', content: '请记住：我不吃香菜' }] });
    await waitFor(() => runtime.facts.some((fact) => fact.text === '我不吃香菜'));
    const promoted = runtime.candidates.find((candidate) => candidate.text === '我不吃香菜');
    assert.equal(promoted?.status, 'promoted');
    assert.equal(runtime.facts.find((fact) => fact.text === '我不吃香菜')?.source, 'user');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('治理 HTTP：读写权限、候选/遗忘/策略端点、租户隔离与持久化失败回滚', async () => {
  const f = fixture();
  try {
    const call = mountRoutes(f.admin);
    const denied = await call('POST /api/memory/extract', { body: { text: '请记住：我以后都用中文回复' }, apiRole: 'readonly' });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'USER_AUTHORIZATION_REQUIRED');
    const deniedPolicy = await call('PATCH /api/memory/governance/policy', { body: { autoPromote: true }, apiRole: 'readonly' });
    assert.equal(deniedPolicy.status, 403);

    const extracted = await call('POST /api/memory/extract', { body: { text: '请记住：我以后都用中文回复' } });
    assert.equal(extracted.status, 200);
    assert.equal(extracted.body.counts.created, 1);
    const id = extracted.body.created[0].id as string;

    const overview = await call('GET /api/memory/governance', {});
    assert.equal(overview.status, 200);
    assert.equal(overview.body.candidates.stats.pending, 1);
    assert.equal(overview.body.embedding.source, 'none');
    assert.equal(overview.body.embedding.status, 'disabled');
    assert.equal(overview.body.policy.autoExtract, true);
    assert.equal((await call('GET /api/memory/governance', { tenantId: 'tenant-b' })).body.candidates.stats.pending, 0);

    const filtered = await call('GET /api/memory/candidates', { query: { status: 'pending', q: '中文' } });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.total, 1);
    assert.equal((await call('GET /api/memory/candidates', { query: { status: 'bogus' } })).status, 400);

    const analyzed = await call('POST /api/memory/candidates/analyze', {});
    assert.equal(analyzed.status, 200);
    assert.equal(analyzed.body.analyzed, 1);

    const promoted = await call('POST /api/memory/candidates/:id/promote', { params: { id }, body: {} });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.body.outcome, 'promoted');
    assert.equal(promoted.body.candidate.status, 'promoted');
    const factId = promoted.body.factId as string;

    const policy = await call('PATCH /api/memory/governance/policy', { body: { autoPromote: true, staleDays: 30 } });
    assert.equal(policy.status, 200);
    assert.equal(policy.body.policy.autoPromote, true);
    assert.equal((await call('PATCH /api/memory/governance/policy', { body: { staleDays: 0 } })).status, 400);

    const scan = await call('POST /api/memory/forget-queue/scan', { body: { staleDays: 1 } });
    assert.equal(scan.status, 200);
    f.advance(2 * 86_400_000);
    const scan2 = await call('POST /api/memory/forget-queue/scan', { body: { staleDays: 1 } });
    const queueItem = scan2.body.items.find((item: any) => item.factId === factId);
    assert.ok(queueItem);
    const kept = await call('POST /api/memory/forget-queue/:id/keep', { params: { id: queueItem.id }, body: { snoozeDays: 7 } });
    assert.equal(kept.status, 200);
    assert.equal(kept.body.item.status, 'kept');
    const list = await call('GET /api/memory/forget-queue', {});
    assert.equal(list.status, 200);
    assert.equal(list.body.stats.kept, 1);

    const embedding = await call('GET /api/memory/embedding', {});
    assert.equal(embedding.status, 200);
    assert.equal(embedding.body.enabled, false);
    const testEmpty = await call('POST /api/memory/embedding/test', { body: {} });
    assert.equal(testEmpty.status, 200);
    assert.equal(testEmpty.body.ok, false);
    assert.equal((await call('PATCH /api/memory/embedding', { body: { enabled: true } })).status, 400);

    const rejectTarget = (await call('POST /api/memory/extract', { body: { text: '我不喜欢喝咖啡' } })).body.created[0].id;
    const rejected = await call('POST /api/memory/candidates/:id/reject', { params: { id: rejectTarget }, body: { reason: '测试拒绝' } });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.candidate.status, 'rejected');
    assert.equal(rejected.body.stats.rejected, 1);
    assert.equal((await call('POST /api/memory/candidates/:id/promote', { params: { id: rejectTarget } })).status, 409);

    const weak = (await f.governance.extract('default', { text: '我希望周末去爬山' })).created[0];
    assert.ok(weak);
    const memoryFile = join(f.root, 'memory.json');
    rmSync(memoryFile);
    mkdirSync(memoryFile);
    const failing = await call('PATCH /api/memory/governance/policy', { body: { autoPromote: false } });
    assert.equal(failing.status, 500);
    assert.equal(failing.body.code, 'MEMORY_PERSIST_FAILED');
    assert.equal(f.governance.getPolicy().autoPromote, true);
    await assert.rejects(() => f.governance.promote('default', weak.id), isCode('MEMORY_PERSIST_FAILED', 500));
    assert.equal(
      f.runtime.facts.some((fact) => fact.text === '我希望周末去爬山'),
      false,
    );
    assert.equal(
      f.governance.listCandidates('default', { status: 'pending' }).candidates.some((item) => item.id === weak.id),
      true,
    );
  } finally {
    f.cleanup();
  }
});
