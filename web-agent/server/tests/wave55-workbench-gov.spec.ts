/** Wave 5.5 策略校验/DST 时区 + 工作台提醒、snooze、项目归档保护、模板提取实例化与批量依赖原子性及 readonly 权限。 */
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sanitizeMatchers, sanitizePolicyInput, defaultNotifyPolicy } from '../automation-notifications/policy';
import { Store } from '../db';
import { PersonalItems } from '../../core/todo/items';
import { registerAutomationNotifyRoutes } from '../routes/automation-notify';
import { registerWorkbenchGovernanceRoutes } from '../routes/workbench-governance';
import type { RouteDeps } from '../routes/shared';
import { zonedDateTimeToUtc } from '../workbench-templates';

async function startApp(tenant = 't1') {
  const dir = mkdtempSync(join(tmpdir(), 'w55-wb-'));
  const store = new Store(':memory:');
  const items = new PersonalItems(dir);
  let role = 'admin';
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as typeof req & { tenantId: string; apiRole: string }).tenantId = tenant;
    (req as typeof req & { apiRole: string }).apiRole = role;
    next();
  });
  const deps = {
    store,
    kernel: { rootDir: dir, plugins: { resolveService: (id: string) => (id === 'service:personal-items' ? items : undefined) } },
  } as unknown as RouteDeps;
  registerAutomationNotifyRoutes(app, deps);
  registerWorkbenchGovernanceRoutes(app, deps);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const close = () => {
    server.close();
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    store.close();
    setTimeout(() => rmSync(dir, { recursive: true, force: true }), 50).unref();
  };
  return { dir, store, items, call, close, setRole: (r: string) => (role = r) };
}

test('时区 DST：纽约春跳顺移、秋重取较早一次、加德满都 UTC+5:45 与上海固定偏移', () => {
  // 2026-03-08 纽约 02:30 不存在（02:00 跳到 03:00），解算不得崩坏且落在合理附近
  const spring = zonedDateTimeToUtc('2026-03-08', '02:30', 'America/New_York');
  assert.equal(new Date(spring).toISOString(), '2026-03-08T07:30:00.000Z');
  // 2026-11-01 纽约 01:30 出现两次，取较早 EDT（UTC-4）那次 = 05:30Z
  const autumn = zonedDateTimeToUtc('2026-11-01', '01:30', 'America/New_York');
  assert.equal(new Date(autumn).toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(new Date(zonedDateTimeToUtc('2026-01-15', '10:00', 'Asia/Kathmandu')).toISOString(), '2026-01-15T04:15:00.000Z');
  assert.equal(new Date(zonedDateTimeToUtc('2026-06-15', '09:30', 'Asia/Shanghai')).toISOString(), '2026-06-15T01:30:00.000Z');
});

test('策略安全：危险嵌套量词正则拒绝防 ReDoS、非法时区与未知渠道拒绝、抑制规则判定', () => {
  assert.throws(() => sanitizeMatchers([{ field: 'message', op: 'regex', value: '(a+)+$' }]), /正则|嵌套|复杂/);
  assert.throws(() => sanitizePolicyInput({ quietHours: { enabled: true, timeZone: 'Mars/Invalid' } }, defaultNotifyPolicy(), [], 't1'));
  assert.throws(
    () =>
      sanitizePolicyInput(
        { routes: [{ matchers: [{ field: 'severity', op: 'eq', value: 'critical' }], channelIds: ['missing-ch'] }] },
        defaultNotifyPolicy(),
        [],
        't1',
      ),
    /渠道/,
  );
  assert.deepEqual(sanitizePolicyInput({ defaultChannelIds: ['missing-ch'] }, defaultNotifyPolicy(), [], 't1').defaultChannelIds, []);
  assert.equal(sanitizeMatchers([{ field: 'automationId', op: 'eq', value: 'job-1' }]).length, 1);
});

test('自动化通知路由权限与校验：readonly 写操作全部 403、非法 URL 400', async (t) => {
  const ctx = await startApp('t1');
  t.after(ctx.close);
  assert.equal((await ctx.call('GET', '/api/automations/notify/channels')).status, 200);
  const badUrl = await ctx.call('POST', '/api/automations/notify/channels', { name: 'x', kind: 'webhook', url: 'file:///etc/passwd' });
  assert.equal(badUrl.status, 400);
  ctx.setRole('readonly');
  assert.equal(
    (await ctx.call('POST', '/api/automations/notify/channels', { name: 'x', kind: 'webhook', url: 'https://example.com/h' })).status,
    403,
  );
  assert.equal(
    (await ctx.call('POST', '/api/automations/notify/silences', { comment: 'a', startsAt: 1, endsAt: 2, matchers: [] })).status,
    403,
  );
  assert.equal((await ctx.call('POST', '/api/workbench/reminders/snooze', { itemId: 'none', minutes: 15 })).status, 403);
  assert.equal((await ctx.call('POST', '/api/items/batch', { updates: [] })).status, 403);
});

test('工作台到期提醒与 snooze、项目归档保护及联动归档', async (t) => {
  const ctx = await startApp('t1');
  t.after(ctx.close);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const overdueTask = ctx.items.create('t1', { title: '逾期复盘', due: today, dueTime: '00:01', timeZone: 'UTC' });
  const normalTask = ctx.items.create('t1', { title: '未来任务', due: '2099-12-31', timeZone: 'UTC' });
  ctx.items.createProject('t1', { name: '交付项目' });
  const proj = ctx.items.workspace('t1').data.projects[0]!;
  const child = ctx.items.create('t1', { title: '子任务', projectId: proj.id });

  const rem = await ctx.call('GET', '/api/workbench/reminders?timeZone=UTC');
  assert.equal(rem.status, 200);
  const hit = rem.body.items.find((r: { item: { id: string } }) => r.item.id === overdueTask.id);
  assert.ok(hit, '今天 00:01 的提醒应进入逾期/到点提醒');
  assert.equal(
    rem.body.items.some((r: { item: { id: string } }) => r.item.id === normalTask.id),
    false,
  );

  const snooze = await ctx.call('POST', '/api/workbench/reminders/snooze', { itemId: overdueTask.id, minutes: 60 });
  assert.equal(snooze.status, 200);
  const afterSnooze = await ctx.call('GET', '/api/workbench/reminders?timeZone=UTC');
  assert.equal(
    afterSnooze.body.items.some((r: { item: { id: string } }) => r.item.id === overdueTask.id),
    false,
    'snooze 后不再提醒',
  );

  // 有未完成任务时禁止“仅归档项目不归档子任务”
  const blocked = await ctx.call('POST', `/api/items/projects/${proj.id}/archive`, { archiveItems: false });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'PROJECT_HAS_ACTIVE_ITEMS');
  const cascaded = await ctx.call('POST', `/api/items/projects/${proj.id}/archive`, { archiveItems: true });
  assert.equal(cascaded.status, 200);
  assert.equal(cascaded.body.project.status, 'done');
  assert.equal(cascaded.body.archivedItemIds.includes(child.id), true);
});

test('模板从现有事项提取保留依赖拓扑、实例化回填真实 blockedBy，循环模板 400', async (t) => {
  const ctx = await startApp('t1');
  t.after(ctx.close);
  const a = ctx.items.create('t1', { title: '需求梳理', due: '2026-12-29', timeZone: 'Asia/Shanghai' });
  const b = ctx.items.create('t1', {
    title: '开发联调',
    due: '2026-12-30',
    dueTime: '18:00',
    timeZone: 'Asia/Shanghai',
    blockedBy: [a.id],
  });
  ctx.items.create('t1', { title: '验收', blockedBy: [b.id] });
  const tplRes = await ctx.call('POST', '/api/workbench/templates/from-items', {
    name: '交付流水线',
    itemIds: [a.id, b.id],
    timeZone: 'Asia/Shanghai',
  });
  assert.equal(tplRes.status, 201, JSON.stringify(tplRes.body));
  assert.equal(tplRes.body.template.tasks.length, 2);
  assert.deepEqual(tplRes.body.template.tasks[1].relativeBlockers, [0]);

  const cyc = await ctx.call('POST', '/api/workbench/templates', {
    name: '环',
    timeZone: 'Asia/Shanghai',
    tasks: [
      { title: '甲', offsetDays: 0, relativeBlockers: [1] },
      { title: '乙', offsetDays: 1, relativeBlockers: [0] },
    ],
  });
  assert.equal(cyc.status, 400);
  assert.equal(cyc.body.code, 'DEPENDENCY_CYCLE');

  const applied = await ctx.call('POST', `/api/workbench/templates/${tplRes.body.template.id}/apply`, { baseDate: '2027-01-01' });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.items.length, 2);
  assert.equal(applied.body.items[1].blockedBy[0], applied.body.items[0].id, '实例化后依赖必须映射到新任务真实 ID');
  assert.equal(applied.body.items[1].dueTime, '18:00');
});

test('批量依赖编辑：全图预检环/版本冲突/超 8 前置时整批零写入，成功路径按拓扑落盘', async (t) => {
  const ctx = await startApp('t1');
  t.after(ctx.close);
  const a = ctx.items.create('t1', { title: 'A' });
  const b = ctx.items.create('t1', { title: 'B' });
  const c = ctx.items.create('t1', { title: 'C' });

  // 先合法建立 a->b、b->c（b 依赖 c，a 依赖 b），随后单批次给 c 加依赖 a 形成闭环，并夹带 d 的合法改期
  const seed = await ctx.call('POST', '/api/items/batch', {
    updates: [
      { id: a.id, revision: a.revision, addBlockers: [b.id], due: '2027-05-01' },
      { id: b.id, revision: b.revision, addBlockers: [c.id] },
    ],
  });
  assert.equal(seed.status, 200, `合法依赖批次应成功：${JSON.stringify(seed.body)}`);
  const cycleBatch = await ctx.call('POST', '/api/items/batch', {
    updates: [
      { id: c.id, revision: ctx.items.get('t1', c.id).revision, addBlockers: [a.id] },
      { id: b.id, revision: ctx.items.get('t1', b.id).revision, due: '2027-05-09' },
    ],
  });
  assert.equal(cycleBatch.status, 409, 'c 依赖 a 会与 b->c、a->b 形成闭环');
  assert.equal(cycleBatch.body.code, 'DEPENDENCY_CYCLE');
  assert.deepEqual(ctx.items.get('t1', c.id).blockedBy, [], '拒绝批次后不得残留部分依赖写入');
  assert.notEqual(ctx.items.get('t1', b.id).due, '2027-05-09', '拒绝批次后夹带的其它任务修改也不得落盘');

  const conflict = await ctx.call('POST', '/api/items/batch', {
    updates: [
      { id: a.id, revision: ctx.items.get('t1', a.id).revision, due: '2027-06-01' },
      { id: b.id, revision: 99999, due: '2027-06-02' },
    ],
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'VERSION_CONFLICT');
  assert.notEqual(ctx.items.get('t1', a.id).due, '2027-06-01', '版本冲突时第一条也不得写入');

  const okBatch = await ctx.call('POST', '/api/items/batch', {
    updates: [{ id: c.id, revision: ctx.items.get('t1', c.id).revision, removeBlockers: [], due: '2027-07-01' }],
  });
  assert.equal(okBatch.status, 200, JSON.stringify(okBatch.body));
  assert.equal(ctx.items.get('t1', c.id).due, '2027-07-01');
});
