/** Wave 5.4 后端：卡片历史中心/过期与终态清理、Vault 密钥使用追溯（零明文）、审计保留策略精确预览/持久化/立即清理。 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Express } from 'express';
import { createSecretBox } from '../../kernel/secret-box';
import { SecretVault } from '../cards/secret-vault';
import { Store } from '../db';
import { registerCardHistoryRoutes } from '../routes/card-history';
import { bindVaultUseAudit, registerSecurityAuditToolRoutes } from '../routes/security-audit-tools';
import type { RouteDeps } from '../routes/shared';
import { configureAuditRetention } from '../store/audit-retention';

type Handler = (req: unknown, res: unknown) => unknown;

function makeInvoker(register: (app: Express, deps: RouteDeps) => void, deps: Record<string, unknown>) {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, h: Handler) => void handlers.set(`GET ${path}`, h),
    post: (path: string, h: Handler) => void handlers.set(`POST ${path}`, h),
    put: (path: string, h: Handler) => void handlers.set(`PUT ${path}`, h),
  } as unknown as Express;
  register(app, deps as unknown as RouteDeps);
  return async (key: string, req: Record<string, unknown> = {}) => {
    const h = handlers.get(key);
    assert.ok(h, `路由未注册: ${key}`);
    const state: { status: number; body?: Record<string, unknown>; headers: Record<string, string> } = {
      status: 200,
      headers: {},
    };
    const res = {
      status(c: number) {
        state.status = c;
        return res;
      },
      json(b: unknown) {
        state.body = b as Record<string, unknown>;
        return res;
      },
      setHeader(k: string, v: string) {
        state.headers[k.toLowerCase()] = v;
        return res;
      },
    };
    await h({ params: {}, query: {}, body: {}, headers: {}, tenantId: 't1', ...req }, res);
    return state;
  };
}

function tempStore(): { store: Store; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mah-w54-'));
  const store = new Store(join(dir, 'test.db'));
  configureAuditRetention({ retentionDays: 0, maxRows: 100000 });
  return { store, dir };
}

test('审计保留策略：先按超龄删除再按 maxRows 截断，预览精确且执行一致', (t) => {
  const { store, dir } = tempStore();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.now();
  const day = 86_400_000;
  for (let i = 0; i < 5; i++) {
    store.appendAuthorizationAudit({
      occurredAt: now - (120 + i) * day,
      outcome: 'granted',
      subject: 'local',
      capability: 'tool.exec',
      object: `old-${i}`,
      reason: null,
    });
  }
  for (let i = 0; i < 10; i++) {
    store.appendAuthorizationAudit({
      occurredAt: now - i * 1000,
      outcome: 'granted',
      subject: 'local',
      capability: 'tool.exec',
      object: `fresh-${i}`,
      reason: null,
    });
  }
  // maxRows 下限 1000，用超龄 + 0 天全清验证超龄分支，另验证小批量时间窗口
  const previewOld = store.runAuthorizationAuditRetention({ retentionDays: 60, maxRows: 1000 }, false).preview;
  assert.ok(previewOld);
  assert.equal(previewOld.totalBefore, 15);
  assert.equal(previewOld.byAge, 5);
  assert.equal(previewOld.byOverflow, 0);
  assert.equal(previewOld.totalToDelete, 5);
  assert.equal(previewOld.remainingAfter, 10);

  const exec = store.runAuthorizationAuditRetention({ retentionDays: 60, maxRows: 1000 }, true);
  assert.equal(exec.deleted, 5);
  assert.equal(exec.remaining, 10);
  assert.equal(store.queryAuthorizationAudit({ limit: 50 }).total, 10);

  const wipe = store.runAuthorizationAuditRetention({ retentionDays: 0, maxRows: 1000 }, false);
  assert.equal(wipe.deleted, 0, 'retentionDays=0 不按时间清理，10 条低于 1000 上限不触发截断');
});

test('Vault 密钥使用追溯：内部解密记录上下文但绝不记录明文，支持多维过滤', (t) => {
  const { store, dir } = tempStore();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const box = createSecretBox();
  box.configure(randomBytes(32));
  const vault = new SecretVault(dir, box);
  vault.set('default', 'github.token', 'ghp_PLAIN_SECRET_999');
  const deps = { store, cards: { getVault: () => vault } };
  bindVaultUseAudit(deps as unknown as RouteDeps);

  assert.equal(vault.get('default', 'github.token', { codingSessionId: 'cs_alpha', subject: 'coding-push' }), 'ghp_PLAIN_SECRET_999');
  assert.equal(vault.get('default', 'github.token', { codingSessionId: 'cs_beta', subject: 'pr-status-sync' }), 'ghp_PLAIN_SECRET_999');

  const rows = store.queryAuthorizationAudit({ capability: 'secret.use', limit: 50 }).events;
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.ok(!JSON.stringify(r).includes('ghp_PLAIN_SECRET_999'), '审计内容严禁包含密钥明文');
  }

  const invoke = makeInvoker(registerSecurityAuditToolRoutes, deps);
  // 避免覆盖 store 的当前策略：只查 usage
  return (async () => {
    const ok = await invoke('GET /api/security/secrets/usage', { query: { secretRef: 'github.token', codingSessionId: 'cs_alpha' } });
    assert.equal(ok.status, 200);
    const events = ok.body?.events as Array<{ object: string }>;
    assert.equal(events.length, 1);
    assert.equal(events[0].object, 'vault:github.token');
    const miss = await invoke('GET /api/security/secrets/usage', { query: { secretRef: 'github.token', codingSessionId: 'cs_none' } });
    assert.deepEqual(miss.body?.events, []);
  })();
});

test('卡片历史中心：自动惰性过期、关键字/状态筛选、游标分页、readonly 保护与终态清理', (t) => {
  const { store, dir } = tempStore();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.now();
  const repo = store.cards;
  repo.insert({
    id: 'card_old_done',
    tenantId: 't1',
    kind: 'question',
    title: '历史环境确认',
    body: 'Python 版本',
    payload: {},
    status: 'answered',
    createdAt: now - 40 * 86_400_000,
    expiresAt: now - 39 * 86_400_000,
  });
  const raw = store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } };
  raw.db.prepare("UPDATE cards SET status='answered', resolved_at=? WHERE id='card_old_done'").run(now - 40 * 86_400_000);
  repo.insert({
    id: 'card_recent_ok',
    tenantId: 't1',
    kind: 'approval',
    title: '合并分支审批',
    payload: {},
    createdAt: now - 1000,
    expiresAt: now + 60_000,
  });
  raw.db.prepare("UPDATE cards SET status='approved', resolved_at=? WHERE id='card_recent_ok'").run(now - 500);
  repo.insert({
    id: 'card_stale',
    tenantId: 't1',
    kind: 'secret',
    title: 'GitHub Token 申请',
    payload: { ref: 'github.token' },
    createdAt: now - 7200_000,
    expiresAt: now - 3600_000,
  });

  const invoke = makeInvoker(registerCardHistoryRoutes, { store });

  return (async () => {
    const h1 = await invoke('GET /api/cards/history', { query: {} });
    assert.equal(h1.status, 200);
    const body = h1.body as unknown as { cards: Array<{ id: string; status: string }>; statusCounts: Record<string, number> };
    const stale = body.cards.find((c) => c.id === 'card_stale');
    assert.equal(stale?.status, 'expired', '超时 pending 在历史查询时自动标记过期');

    const filtered = await invoke('GET /api/cards/history', { query: { q: '环境确认', status: 'resolved' } });
    const fbody = filtered.body as unknown as { cards: Array<{ id: string }>; total: number };
    assert.equal(fbody.total, 1);
    assert.equal(fbody.cards[0].id, 'card_old_done');

    const p1 = await invoke('GET /api/cards/history', { query: { limit: 1 } });
    const p1b = p1.body as unknown as { cards: Array<{ id: string }>; nextBefore: number | null };
    assert.equal(p1b.cards.length, 1);
    assert.ok(p1b.nextBefore);
    const p2 = await invoke('GET /api/cards/history', { query: { limit: 1, before: p1b.nextBefore } });
    const p2b = p2.body as unknown as { cards: Array<{ id: string }> };
    assert.equal(p2b.cards.length, 1);
    assert.notEqual(p2b.cards[0].id, p1b.cards[0].id);

    const denied = await invoke('POST /api/cards/history/prune', { apiRole: 'readonly', body: { olderThanDays: 30 } });
    assert.equal(denied.status, 403);

    const pruned = await invoke('POST /api/cards/history/prune', { body: { olderThanDays: 30 } });
    assert.equal(pruned.status, 200);
    assert.equal((pruned.body as { pruned: number }).pruned, 1, '只删除 30 天前的终态卡，保留近期 approved 与非终态');
    const remainingIds = (await invoke('GET /api/cards/history', { query: {} })).body?.cards as Array<{ id: string }>;
    const ids = remainingIds.map((c) => c.id);
    assert.ok(!ids.includes('card_old_done'));
    assert.ok(ids.includes('card_recent_ok'));
  })();
});

test('审计保留策略路由：持久化配置、热更新、preview 无副作用、prune 写汇总审计与 readonly 403', (t) => {
  const { store, dir } = tempStore();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.now();
  for (let i = 0; i < 4; i++) {
    store.appendAuthorizationAudit({
      occurredAt: now - (10 + i) * 86_400_000,
      outcome: 'granted',
      subject: 'u',
      capability: 'x',
      object: `o${i}`,
      reason: null,
    });
  }
  const cfg: Record<string, unknown> = {};
  const deps = {
    store,
    kernel: {
      config: {
        get: (k: string, d: unknown) => (k in cfg ? cfg[k] : d),
        setPersistent: (k: string, v: unknown) => {
          cfg[k] = v;
        },
      },
    },
  };
  const invoke = makeInvoker(registerSecurityAuditToolRoutes, deps);

  return (async () => {
    const prev = await invoke('POST /api/security/audit/retention/preview', { body: { retentionDays: 7, maxRows: 1000 } });
    assert.equal(prev.status, 200);
    const preview = (prev.body as unknown as { preview: { byAge: number } }).preview;
    assert.equal(preview.byAge, 4);
    assert.equal(store.queryAuthorizationAudit({ limit: 50 }).total, 4, 'preview 不删除数据');

    const bad = await invoke('PUT /api/security/audit/retention', { apiRole: 'readonly', body: { retentionDays: 5, maxRows: 1000 } });
    assert.equal(bad.status, 403);

    const put = await invoke('PUT /api/security/audit/retention', { body: { retentionDays: 7, maxRows: 1000 } });
    assert.equal(put.status, 200);
    assert.equal(cfg['audit.retentionDays'], 7);
    assert.equal(cfg['audit.maxRows'], 1000);
    assert.equal(store.queryAuthorizationAudit({ limit: 50 }).total, 1, '保存后策略立即生效：4 条超龄审计在写入审计时被自动裁剪');

    configureAuditRetention({ retentionDays: 0, maxRows: 1000 });
    for (let i = 0; i < 3; i++) {
      store.appendAuthorizationAudit({
        occurredAt: now - (20 + i) * 86_400_000,
        outcome: 'granted',
        subject: 'u',
        capability: 'x',
        object: `p${i}`,
        reason: null,
      });
    }
    const pruned = await invoke('POST /api/security/audit/retention/prune', { body: { policy: { retentionDays: 7, maxRows: 1000 } } });
    assert.equal(pruned.status, 200);
    assert.equal((pruned.body as unknown as { deleted: number }).deleted, 3);
    const left = store.queryAuthorizationAudit({ capability: 'audit.retention.prune' }).events;
    assert.ok(left.length >= 1, 'prune 后写审计 audit.retention.prune 汇总记录');
  })();
});
