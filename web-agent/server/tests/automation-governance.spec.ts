/** 自动化治理：并发排队、失败告警聚合与策略、幂等键、导入导出与强制草稿待确认。 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, describe, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { AutomationService } from '../automations';
import { Store } from '../db';
import type { RunService } from '../run-service';
import type { RunEvent, RunRecord } from '../../kernel/run';
import { previewAutomationImport } from '../automation-portability';
import { AUTOMATION_BUNDLE_FORMAT } from '../automation-bundle';
import { registerAutomationRoutes } from '../routes/automations';
import type { RouteDeps } from '../routes/shared';

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* Windows 可能延迟释放 */
    }
  }
});

const NOW = Date.UTC(2026, 2, 1, 12, 0, 0);

function setup(initialNow = NOW) {
  const root = mkdtempSync(join(tmpdir(), 'mh-automation-governance-'));
  roots.push(root);
  const store = new Store(':memory:');
  store.upsertProvider({ id: 'fixture', label: 'Fixture', baseUrl: 'https://example.test/v1', apiKey: '', model: 'fixture-model' });
  let now = initialNow;
  let sequence = 0;
  const listeners = new Map<string, Set<(event: RunEvent) => void>>();
  const runs = {
    create(
      session: { id: string; tenantId?: string },
      input: { message: string; provider?: string; model?: string; origin?: RunRecord['origin'] },
    ) {
      const id = `run-${++sequence}`;
      const record: RunRecord = {
        id,
        sessionId: session.id,
        tenantId: session.tenantId ?? 'default',
        rootId: id,
        depth: 0,
        objective: input.message,
        providerId: input.provider ?? 'fixture',
        model: input.model ?? 'fixture-model',
        status: 'running',
        createdAt: now,
        updatedAt: now,
        cost: 0,
        tokensIn: 0,
        tokensOut: 0,
        authorization: { workspace: root, profile: 'standard', readOnly: false, revision: 0 },
        ...(input.origin ? { origin: input.origin } : {}),
      };
      store.runs.create(record);
      store.runs.append(id, 'start', { runId: id });
      return record;
    },
    get(id: string, tenantId: string) {
      const run = store.runs.get(id, tenantId);
      if (!run) throw new Error('任务不存在');
      return run;
    },
    cancel(id: string, tenantId: string) {
      const run = store.runs.get(id, tenantId)!;
      const event = store.runs.update(run, { status: 'cancelled' });
      for (const listener of listeners.get(id) ?? []) listener(event);
      return run;
    },
    subscribe(id: string, listener: (event: RunEvent) => void) {
      const set = listeners.get(id) ?? new Set();
      set.add(listener);
      listeners.set(id, set);
      return () => {
        set.delete(listener);
      };
    },
  } satisfies Pick<RunService, 'create' | 'get' | 'cancel' | 'subscribe'>;
  const finishRun = (id: string, status: 'completed' | 'failed' = 'completed', patch: Partial<RunRecord> = {}) => {
    const run = store.runs.get(id, 'default')!;
    const event = store.runs.update(run, { status, ...patch });
    for (const listener of listeners.get(id) ?? []) listener(event);
  };
  const service = new AutomationService(
    store,
    () => root,
    () => now,
  );
  service.attach(runs);
  return {
    root,
    store,
    service,
    create: (input: Record<string, unknown>, tenantId = 'default') => service.create(tenantId, input, 'user'),
    now: () => now,
    setNow(value: number) {
      now = value;
    },
    advance(ms: number) {
      now += ms;
      return now;
    },
    finishRun,
  };
}

function errorCode(code: string) {
  return (error: unknown) => (error as { code?: string }).code === code;
}

function mountRoutes(service: AutomationService) {
  const handlers = new Map<string, (req: any, res: any) => unknown>();
  const order: string[] = [];
  const register = (method: string) => (path: string, handler: (req: any, res: any) => unknown) => {
    const key = `${method} ${path}`;
    handlers.set(key, handler);
    order.push(key);
  };
  const app = {
    get: register('GET'),
    post: register('POST'),
    patch: register('PATCH'),
    delete: register('DELETE'),
    put: register('PUT'),
  } as unknown as Express;
  registerAutomationRoutes(app, { automations: service } as unknown as RouteDeps);
  const call = async (key: string, req: Record<string, unknown> = {}) => {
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
    const headers = (req.headers as Record<string, string> | undefined) ?? {};
    const request = {
      params: {},
      query: {},
      body: {},
      apiRole: 'member',
      tenantId: 'default',
      ...req,
      get(name: string) {
        return headers[name.toLowerCase()];
      },
    };
    await handler(request, res);
    return state;
  };
  return Object.assign(call, { order });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

function buildBundle(automations: Record<string, unknown>[], exportedAt = NOW) {
  const payload = { format: AUTOMATION_BUNDLE_FORMAT, version: 1, exportedAt, automations };
  const digest = createHash('sha256')
    .update(JSON.stringify(canonical(payload)), 'utf8')
    .digest('hex');
  return { ...payload, integrity: { algorithm: 'sha256', digest } };
}

function importItem(patch: Record<string, unknown> = {}) {
  return {
    id: 'import-auto-1',
    name: '导入任务',
    prompt: '检查工作区变化',
    trigger: { type: 'manual' },
    deliveryPolicy: 'inherit',
    retryPolicy: { maxAttempts: 2, backoffMs: 60_000, backoffMultiplier: 2 },
    misfireGraceMs: 86_400_000,
    overlapPolicy: 'queue',
    providerId: 'fixture',
    model: 'fixture-model',
    materials: [],
    ...patch,
  };
}

describe('自动化并发排队、失败告警、幂等键与导入导出', () => {
  test('并发策略默认 skip、支持 queue 排队与暂停清理，且变更需重新确认', async () => {
    const f = setup();
    try {
      const created = f.create({ name: '并发测试', prompt: '检查', trigger: { type: 'manual' } });
      assert.equal(created.overlapPolicy, 'skip');
      assert.throws(
        () => f.create({ name: '坏并发', prompt: 'x', trigger: { type: 'manual' }, overlapPolicy: 'parallel' }),
        errorCode('INVALID_OVERLAP_POLICY'),
      );

      const updated = f.service.update('default', created.id, created.revision, { overlapPolicy: 'queue' }, 'user');
      assert.equal(updated.overlapPolicy, 'queue');
      assert.equal(updated.state, 'draft');
      assert.equal(updated.approval, 'pending');
      const confirmed = f.service.confirm('default', updated.id, updated.revision);

      const first = f.service.runNow('default', confirmed.id, confirmed.revision);
      assert.equal(first.state, 'running');
      f.advance(1);
      const second = f.service.runNow('default', confirmed.id);
      assert.equal(second.state, 'queued');
      assert.equal(second.reason, 'manual');
      f.advance(1);
      const third = f.service.runNow('default', confirmed.id);
      assert.equal(third.state, 'skipped');
      assert.match(third.reason ?? '', /已有排队中的运行/);

      f.finishRun(first.runId!, 'completed');
      const started = f.store.automations.getOccurrence('default', second.id)!;
      assert.equal(started.state, 'running');
      assert.ok(started.runId);
      f.finishRun(started.runId!, 'completed');
      assert.equal(f.store.automations.getOccurrence('default', second.id)?.state, 'completed');
      assert.equal(f.store.automations.queued('default', confirmed.id).length, 0);

      f.advance(1);
      const running = f.service.runNow('default', confirmed.id);
      f.advance(1);
      const queued = f.service.runNow('default', confirmed.id);
      assert.equal(queued.state, 'queued');
      const latest = f.service.get('default', confirmed.id);
      const paused = f.service.pause('default', confirmed.id, latest.revision);
      assert.equal(paused.state, 'paused');
      const skipped = f.store.automations.getOccurrence('default', queued.id)!;
      assert.equal(skipped.state, 'skipped');
      assert.match(skipped.reason ?? '', /自动化已暂停/);
      assert.equal(running.state, 'running');
    } finally {
      f.store.close();
    }
  });

  test('失败告警聚合：ack 后复发重新打开、达到阈值升级、成功后自动恢复、策略重算与租户隔离', async () => {
    const f = setup();
    try {
      const item = f.create({ name: '告警任务', prompt: '执行', trigger: { type: 'manual' } });
      const failOnce = (why: string) => {
        f.advance(1);
        const occ = f.service.runNow('default', item.id);
        f.finishRun(occ.runId!, 'failed', { error: why });
        return occ;
      };

      failOnce('第一次失败');
      let listed = f.service.listAlerts('default', 'active');
      assert.equal(listed.alerts.length, 1);
      assert.equal(listed.alerts[0]?.status, 'open');
      assert.equal(listed.alerts[0]?.severity, 'warning');
      assert.equal(listed.alerts[0]?.occurrenceCount, 1);
      assert.equal(listed.alerts[0]?.automationName, '告警任务');
      assert.equal(listed.counts.active, 1);
      const alertId = listed.alerts[0]!.id;

      const acked = f.service.ackAlert('default', alertId);
      assert.equal(acked.status, 'acknowledged');
      assert.ok(acked.acknowledgedAt);
      assert.equal(f.service.ackAlert('default', alertId).status, 'acknowledged');

      failOnce('第二次失败');
      listed = f.service.listAlerts('default', 'active');
      assert.equal(listed.alerts.length, 1, '同一自动化未解决告警应聚合而不是新增');
      assert.equal(listed.alerts[0]?.id, alertId);
      assert.equal(listed.alerts[0]?.status, 'open');
      assert.equal(listed.alerts[0]?.occurrenceCount, 2);
      assert.equal(listed.alerts[0]?.acknowledgedAt, undefined);

      failOnce('第三次失败');
      listed = f.service.listAlerts('default', 'active');
      assert.equal(listed.alerts[0]?.severity, 'critical');
      assert.equal(listed.alerts[0]?.occurrenceCount, 3);

      const policy = f.service.updateAlertPolicy('default', { criticalThreshold: 4 });
      assert.equal(policy.criticalThreshold, 4);
      assert.equal(f.service.listAlerts('default', 'active').alerts[0]?.severity, 'warning');
      f.service.updateAlertPolicy('default', { criticalThreshold: 2 });
      assert.equal(f.service.listAlerts('default', 'active').alerts[0]?.severity, 'critical');
      assert.throws(() => f.service.updateAlertPolicy('default', { criticalThreshold: 0 }), errorCode('INVALID_ALERT_POLICY'));
      assert.throws(() => f.service.updateAlertPolicy('default', { criticalThreshold: 21 }), errorCode('INVALID_ALERT_POLICY'));

      f.advance(1);
      const ok = f.service.runNow('default', item.id);
      f.finishRun(ok.runId!, 'completed');
      const afterSuccess = f.service.listAlerts('default', 'all');
      assert.equal(afterSuccess.alerts[0]?.status, 'resolved');
      assert.ok(afterSuccess.alerts[0]?.resolvedAt);
      assert.equal(afterSuccess.counts.active, 0);
      assert.equal(afterSuccess.counts.resolved, 1);
      assert.throws(() => f.service.ackAlert('default', alertId), errorCode('AUTOMATION_ALERT_RESOLVED'));

      failOnce('恢复后再次失败');
      listed = f.service.listAlerts('default', 'active');
      assert.equal(listed.alerts.length, 1);
      assert.notEqual(listed.alerts[0]?.id, alertId, '已解决告警后新失败应新建告警');
      assert.equal(listed.alerts[0]?.occurrenceCount, 1);

      const manual = f.service.resolveAlert('default', listed.alerts[0]!.id, '已人工处理');
      assert.equal(manual.status, 'resolved');
      assert.equal(manual.resolutionNote, '已人工处理');
      assert.equal(f.service.resolveAlert('default', manual.id).status, 'resolved');
      assert.throws(() => f.service.ackAlert('default', 'missing'), errorCode('AUTOMATION_ALERT_NOT_FOUND'));
      assert.equal(f.service.listAlerts('other').alerts.length, 0);
      assert.throws(() => f.service.ackAlert('other', alertId), errorCode('AUTOMATION_ALERT_NOT_FOUND'));

      const duplicate = f.store.automations.alerts.recordFailure({
        tenantId: 'default',
        automationId: item.id,
        occurrenceId: listed.alerts[0]?.lastOccurrenceId ?? 'occ',
        message: '重复 finalize',
        threshold: 3,
        now: f.now(),
      });
      assert.equal(duplicate.occurrenceCount, 1, '同一 occurrence 重复记录不重复计数');
    } finally {
      f.store.close();
    }
  });

  test('自动重试期间不告警，最终失败才告警；enabled 供应商回退与空供应商错误', async () => {
    const f = setup();
    try {
      const item = f.create({
        name: '重试告警',
        prompt: '重试',
        trigger: { type: 'manual' },
        retryPolicy: { maxAttempts: 2, backoffMs: 1_000, backoffMultiplier: 2 },
      });
      const first = f.service.runNow('default', item.id);
      f.finishRun(first.runId!, 'failed', { error: '首次失败' });
      assert.equal(f.service.listAlerts('default', 'all').counts.total, 0);
      const retrying = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(retrying.state, 'retrying');
      f.setNow(retrying.nextRetryAt!);
      await f.service.tick(f.now());
      const second = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(second.state, 'running');
      f.finishRun(second.runId!, 'failed', { error: '二次失败' });
      const alerts = f.service.listAlerts('default', 'active');
      assert.equal(alerts.alerts.length, 1);
      assert.equal(alerts.alerts[0]?.occurrenceCount, 1);
    } finally {
      f.store.close();
    }
  });

  test('Idempotency-Key：创建与手动运行回放不重复、异载荷冲突、失败不占用键、租户隔离', async () => {
    const f = setup();
    try {
      const payload = { name: '幂等任务', prompt: '检查', trigger: { type: 'manual' } };
      const first = f.service.create('default', payload, 'user', undefined, ' create-key ');
      const replay = f.service.create('default', { ...payload }, 'user', undefined, 'create-key');
      assert.equal(replay.id, first.id);
      assert.equal(f.service.list('default').filter((item) => item.name === '幂等任务').length, 1);
      assert.throws(
        () => f.service.create('default', { ...payload, name: '另一个名字' }, 'user', undefined, 'create-key'),
        errorCode('IDEMPOTENCY_KEY_CONFLICT'),
      );
      assert.throws(() => f.service.create('default', payload, 'user', undefined, 'bad key'), errorCode('INVALID_IDEMPOTENCY_KEY'));
      assert.throws(() => f.service.create('default', payload, 'user', undefined, 'x'.repeat(129)), errorCode('INVALID_IDEMPOTENCY_KEY'));
      assert.throws(
        () => f.service.create('default', { name: '', prompt: 'x', trigger: { type: 'manual' } }, 'user', undefined, 'failed-key'),
        errorCode('INVALID_AUTOMATION'),
      );
      const recovered = f.service.create('default', payload, 'user', undefined, 'failed-key');
      assert.equal(recovered.name, '幂等任务');

      f.advance(1);
      const occ = f.service.runNow('default', first.id, undefined, 'run-key');
      const occReplay = f.service.runNow('default', first.id, undefined, 'run-key');
      assert.equal(occReplay.id, occ.id);
      assert.equal(f.store.automations.occurrences('default', first.id).length, 1);
      assert.throws(() => f.service.runNow('default', first.id, first.revision, 'run-key'), errorCode('IDEMPOTENCY_KEY_CONFLICT'));

      const other = f.service.create('tenant-b', payload, 'user', undefined, 'create-key');
      assert.notEqual(other.id, first.id);
      assert.equal(other.tenantId, 'tenant-b');
    } finally {
      f.store.close();
    }
  });

  test('自动化导入导出：校验和、冲突策略、逐项决策、强制草稿待确认、附件/供应商告警与原子失败', () => {
    const f = setup();
    try {
      const active = f.create({ name: '导出任务', prompt: '原提示', trigger: { type: 'manual' }, overlapPolicy: 'queue' });
      assert.equal(active.state, 'active');
      assert.equal(active.approval, 'confirmed');
      const exported = f.service.exportAutomations('default');
      assert.match(exported.filename, /^maharness-automations-\d{4}-\d{2}-\d{2}\.json$/);
      const bundle = JSON.parse(exported.content) as {
        format: string;
        automations: Record<string, unknown>[];
        integrity: { digest: string };
      };
      assert.equal(bundle.format, AUTOMATION_BUNDLE_FORMAT);
      assert.equal(bundle.automations.length, 1);
      assert.equal('state' in (bundle.automations[0] ?? {}), false);
      assert.equal('approval' in (bundle.automations[0] ?? {}), false);
      assert.throws(() => f.service.exportAutomations('default', ['missing']), errorCode('AUTOMATION_NOT_FOUND'));

      const tampered = structuredClone(bundle);
      tampered.automations[0]!.name = '被篡改';
      assert.throws(() => f.service.previewAutomationImport('default', tampered), errorCode('AUTOMATION_IMPORT_INTEGRITY'));

      const skipped = f.service.previewAutomationImport('default', bundle);
      assert.equal(skipped.items[0]?.kind, 'conflict');
      assert.equal(skipped.items[0]?.action, 'skip');
      assert.equal(skipped.requiresConfirmation, true);
      assert.match(skipped.warnings[0] ?? '', /待确认/);
      const skippedResult = f.service.importAutomations('default', bundle);
      assert.deepEqual(skippedResult.summary, { added: 0, replaced: 0, copied: 0, skipped: 1 });

      const overwriteBundle = buildBundle([
        importItem({
          id: active.id,
          name: '覆盖后任务',
          prompt: '新提示',
          overlapPolicy: 'skip',
          providerId: 'gone',
          model: undefined,
          materials: [{ id: 'missing-material', version: 'a'.repeat(64) }],
        }),
      ]);
      const overwritePlan = f.service.previewAutomationImport('default', { bundle: overwriteBundle, strategy: 'overwrite' });
      assert.equal(overwritePlan.items[0]?.action, 'replace');
      assert.ok(overwritePlan.items[0]?.warnings.some((w) => w.includes('回退')));
      assert.ok(overwritePlan.items[0]?.warnings.some((w) => w.includes('附件')));
      const overwriteResult = f.service.importAutomations('default', { bundle: overwriteBundle, strategy: 'overwrite' });
      assert.deepEqual(overwriteResult.summary, { added: 0, replaced: 1, copied: 0, skipped: 0 });
      assert.ok(overwriteResult.warnings.some((w) => w.includes('待确认')));
      const replaced = f.service.get('default', active.id);
      assert.equal(replaced.name, '覆盖后任务');
      assert.equal(replaced.state, 'draft');
      assert.equal(replaced.approval, 'pending');
      assert.equal(replaced.nextDueAt, undefined);
      assert.equal(replaced.providerId, 'fixture');
      assert.equal(replaced.model, 'fixture-model');
      assert.equal(replaced.overlapPolicy, 'skip');
      assert.equal(replaced.materials.length, 0);
      assert.equal(replaced.revision, active.revision + 1);

      const copyBundle = buildBundle([importItem({ id: active.id, name: '副本任务' })]);
      const copied = f.service.importAutomations('default', { bundle: copyBundle, strategy: 'copy' });
      assert.equal(copied.summary.copied, 1);
      assert.notEqual(copied.automations[0]?.id, active.id);
      assert.equal(f.service.get('default', copied.automations[0]!.id).approval, 'pending');

      const mixed = buildBundle([importItem({ id: active.id, name: '逐项替换' }), importItem({ id: 'brand-new-auto', name: '新任务' })]);
      const plan = f.service.previewAutomationImport('default', {
        bundle: mixed,
        resolutions: { [active.id]: 'replace', 'brand-new-auto': 'skip' },
      });
      assert.deepEqual(
        plan.items.map((item) => item.action),
        ['replace', 'skip'],
      );
      const applied = f.service.importAutomations('default', {
        bundle: mixed,
        resolutions: { [active.id]: 'replace', 'brand-new-auto': 'add' },
      });
      assert.deepEqual(applied.summary, { added: 1, replaced: 1, copied: 0, skipped: 0 });
      const added = f.service.get('default', 'brand-new-auto');
      assert.equal(added.state, 'draft');
      assert.equal(added.approval, 'pending');
      assert.equal(added.overlapPolicy, 'queue');

      assert.throws(
        () => f.service.previewAutomationImport('default', { bundle: mixed, resolutions: { [active.id]: 'add' } }),
        errorCode('INVALID_IMPORT_RESOLUTION'),
      );
      assert.throws(
        () => f.service.previewAutomationImport('default', { bundle: mixed, strategy: 'bad' }),
        errorCode('INVALID_IMPORT_STRATEGY'),
      );
      assert.throws(
        () => f.service.previewAutomationImport('default', { ...mixed, format: 'other' }),
        errorCode('AUTOMATION_IMPORT_UNSUPPORTED_FORMAT'),
      );
      assert.throws(
        () => f.service.previewAutomationImport('default', { ...mixed, version: 9 }),
        errorCode('AUTOMATION_IMPORT_UNSUPPORTED_VERSION'),
      );
      const duplicate = buildBundle([importItem({ id: 'dup' }), importItem({ id: 'dup' })]);
      assert.throws(() => f.service.previewAutomationImport('default', duplicate), errorCode('AUTOMATION_IMPORT_BUNDLE_DUPLICATE_ID'));

      const crossTenant = f.service.importAutomations('tenant-b', buildBundle([importItem({ id: 'shared-id', name: 'B 租户任务' })]));
      assert.equal(crossTenant.automations[0]?.id, 'shared-id');
      const crossPlan = f.service.previewAutomationImport(
        'default',
        buildBundle([importItem({ id: 'shared-id', name: '默认租户同名 id' })]),
      );
      assert.ok(crossPlan.items[0]?.warnings.some((w) => w.includes('其他租户')));
      const crossApply = f.service.importAutomations('default', buildBundle([importItem({ id: 'shared-id', name: '默认租户同名 id' })]));
      assert.notEqual(crossApply.automations[0]?.id, 'shared-id');

      const before = f.service.list('default').length;
      const invalidBundle = buildBundle([
        importItem({ id: 'will-rollback-1', name: '第一项' }),
        importItem({ id: 'will-rollback-2', name: '第二项坏触发器', trigger: { type: 'schedule', recurrence: 'bad' } }),
      ]);
      assert.throws(() => f.service.importAutomations('default', invalidBundle), errorCode('INVALID_TRIGGER'));
      assert.equal(f.service.list('default').length, before, '解析校验失败不得写入任何自动化');

      const emptyProviders = new Store(':memory:');
      try {
        assert.throws(
          () => previewAutomationImport(emptyProviders, () => f.root, 'default', buildBundle([importItem({ id: 'need-provider' })]), NOW),
          errorCode('PROVIDER_UNAVAILABLE'),
        );
      } finally {
        emptyProviders.close();
      }
    } finally {
      f.store.close();
    }
  });

  test('HTTP 路由：告警中心/策略、导出头与导入预览、幂等键透传、只读拒绝与路由顺序', async () => {
    const f = setup();
    try {
      const routes = mountRoutes(f.service);
      const alertIndex = routes.order.indexOf('GET /api/automations/alerts');
      const detailIndex = routes.order.indexOf('GET /api/automations/:id');
      const deliveryIndex = routes.order.indexOf('GET /api/automations/deliveries');
      assert.ok(alertIndex >= 0 && detailIndex >= 0 && alertIndex < detailIndex, '静态告警路由必须早于 :id');
      assert.ok(deliveryIndex >= 0 && deliveryIndex < detailIndex, '静态投递路由必须早于 :id');

      const create = await routes('POST /api/automations', {
        body: { name: 'HTTP 幂等', prompt: '检查', trigger: { type: 'manual' } },
        headers: { 'idempotency-key': 'http-create-1' },
      });
      assert.equal(create.status, 201);
      const createdId = (create.body as { automation: { id: string } }).automation.id;
      const replay = await routes('POST /api/automations', {
        body: { name: 'HTTP 幂等', prompt: '检查', trigger: { type: 'manual' } },
        headers: { 'idempotency-key': 'http-create-1' },
      });
      assert.equal((replay.body as { automation: { id: string } }).automation.id, createdId);
      const conflict = await routes('POST /api/automations', {
        body: { name: 'HTTP 幂等改名', prompt: '检查', trigger: { type: 'manual' } },
        headers: { 'idempotency-key': 'http-create-1' },
      });
      assert.equal(conflict.status, 409);
      assert.equal((conflict.body as { code: string }).code, 'IDEMPOTENCY_KEY_CONFLICT');

      const run = await routes('POST /api/automations/:id/run', {
        params: { id: createdId },
        body: {},
        headers: { 'idempotency-key': 'http-run-1' },
      });
      assert.equal(run.status, 202);
      const runReplay = await routes('POST /api/automations/:id/run', {
        params: { id: createdId },
        body: {},
        headers: { 'idempotency-key': 'http-run-1' },
      });
      assert.equal(
        (runReplay.body as { occurrence: { id: string } }).occurrence.id,
        (run.body as { occurrence: { id: string } }).occurrence.id,
      );

      const runId = (run.body as { occurrence: { runId: string } }).occurrence.runId;
      f.finishRun(runId, 'failed', { error: 'HTTP 告警' });
      const alerts = await routes('GET /api/automations/alerts', { query: { status: 'active' } });
      assert.equal(alerts.status, 200);
      const alertList = alerts.body as { alerts: { id: string }[]; counts: { active: number } };
      assert.equal(alertList.alerts.length, 1);
      assert.equal(alertList.counts.active, 1);
      const ack = await routes('POST /api/automations/alerts/:id/ack', { params: { id: alertList.alerts[0]!.id } });
      assert.equal(ack.status, 200);
      const resolved = await routes('POST /api/automations/alerts/:id/resolve', {
        params: { id: alertList.alerts[0]!.id },
        body: { note: '路由解决' },
      });
      assert.equal((resolved.body as { alert: { status: string } }).alert.status, 'resolved');
      const policyGet = await routes('GET /api/automations/alerts/policy');
      assert.equal((policyGet.body as { policy: { criticalThreshold: number } }).policy.criticalThreshold, 3);
      const policyPut = await routes('PUT /api/automations/alerts/policy', { body: { criticalThreshold: 5 } });
      assert.equal((policyPut.body as { policy: { criticalThreshold: number } }).policy.criticalThreshold, 5);
      assert.equal((await routes('GET /api/automations/alerts', { query: { status: 'bad' } })).status, 400);

      const exportRes = await routes('GET /api/automations/export', { query: { ids: createdId } });
      assert.equal(exportRes.status, 200);
      assert.match(exportRes.headers['content-type'] ?? '', /application\/json/);
      assert.match(exportRes.headers['content-disposition'] ?? '', /attachment; filename="maharness-automations-/);
      const exportedBundle = JSON.parse(String(exportRes.body)) as Record<string, unknown>;
      const previewRes = await routes('POST /api/automations/import/preview', { body: { bundle: exportedBundle, strategy: 'overwrite' } });
      assert.equal(previewRes.status, 200);
      assert.equal((previewRes.body as { items: { action: string }[] }).items[0]?.action, 'replace');
      const importRes = await routes('POST /api/automations/import', { body: { bundle: exportedBundle, strategy: 'overwrite' } });
      assert.equal(importRes.status, 200);
      assert.equal((importRes.body as { requiresConfirmation: boolean }).requiresConfirmation, true);

      const readonly = await routes('POST /api/automations/import', { body: { bundle: exportedBundle }, apiRole: 'readonly' });
      assert.equal(readonly.status, 403);
      assert.equal((readonly.body as { code: string }).code, 'USER_AUTHORIZATION_REQUIRED');
      const readonlyAck = await routes('POST /api/automations/alerts/:id/ack', { params: { id: 'x' }, apiRole: 'readonly' });
      assert.equal(readonlyAck.status, 403);
      const readonlyPolicy = await routes('PUT /api/automations/alerts/policy', { body: { criticalThreshold: 3 }, apiRole: 'readonly' });
      assert.equal(readonlyPolicy.status, 403);
      const readonlyPreview = await routes('POST /api/automations/import/preview', {
        body: { bundle: exportedBundle },
        apiRole: 'readonly',
      });
      assert.equal(readonlyPreview.status, 403);
      const openExport = await routes('GET /api/automations/export', { query: { ids: createdId }, apiRole: 'readonly' });
      assert.equal(openExport.status, 200);
    } finally {
      f.store.close();
    }
  });

  test('schema v30 迁移包含并发策略列、告警表、策略表与幂等表', () => {
    const store = new Store(':memory:');
    try {
      const automations = store.automations as unknown as { db: { prepare: (sql: string) => { all: () => { name: string }[] } } };
      assert.ok(
        automations.db
          .prepare('PRAGMA table_info(automations_v3)')
          .all()
          .some((col) => col.name === 'overlap_policy'),
      );
      for (const table of ['automation_alerts_v1', 'automation_alert_policies_v1', 'automation_idempotency_v1']) {
        const tables = automations.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
        assert.ok(
          tables.some((row) => (row as { name?: string }).name === table),
          `缺少表 ${table}`,
        );
      }
    } finally {
      store.close();
    }
  });
});
