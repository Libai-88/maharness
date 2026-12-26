import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutomationService } from '../automations';
import { Store } from '../db';
import type { RunService } from '../run-service';
import type { RunEvent, RunRecord } from '../../kernel/run';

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

function setup(nowValue = Date.UTC(2026, 2, 1, 12, 0, 0)) {
  const root = mkdtempSync(join(tmpdir(), 'mh-automation-resilience-'));
  roots.push(root);
  const store = new Store(':memory:');
  store.upsertProvider({ id: 'fixture', label: 'Fixture', baseUrl: 'https://example.test/v1', apiKey: '', model: 'fixture-model' });
  let now = nowValue;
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
    store,
    service,
    runs,
    create: (input: Record<string, unknown>) => service.create('default', input, 'user'),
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

describe('自动化韧性：重试策略与补跑窗口', () => {
  test('策略默认值、校验与敏感字段重新确认', () => {
    const f = setup();
    try {
      const created = f.create({
        name: '默认策略',
        prompt: '检查队列',
        trigger: { type: 'manual' },
      });
      assert.deepEqual(created.retryPolicy, { maxAttempts: 1, backoffMs: 60_000, backoffMultiplier: 2 });
      assert.equal(created.misfireGraceMs, 24 * 60 * 60_000);

      assert.throws(
        () => f.create({ name: '坏策略', prompt: 'x', trigger: { type: 'manual' }, retryPolicy: { maxAttempts: 9 } }),
        (error: unknown) => (error as { code?: string }).code === 'INVALID_RETRY_POLICY',
      );
      assert.throws(
        () => f.create({ name: '坏窗口', prompt: 'x', trigger: { type: 'manual' }, misfireGraceMs: -1 }),
        (error: unknown) => (error as { code?: string }).code === 'INVALID_MISFIRE_GRACE',
      );

      const updated = f.service.update(
        'default',
        created.id,
        created.revision,
        { retryPolicy: { maxAttempts: 3, backoffMs: 2_000, backoffMultiplier: 2 } },
        'user',
      );
      assert.deepEqual(updated.retryPolicy, { maxAttempts: 3, backoffMs: 2_000, backoffMultiplier: 2 });
      assert.equal(updated.state, 'draft');
      assert.equal(updated.approval, 'pending');
    } finally {
      f.store.close();
    }
  });

  test('运行失败按指数退避自动重试，达到上限后终止', async () => {
    const f = setup();
    try {
      const item = f.create({
        name: '重试任务',
        prompt: '处理消息',
        trigger: { type: 'manual' },
        retryPolicy: { maxAttempts: 3, backoffMs: 1_000, backoffMultiplier: 2 },
      });
      const first = f.service.runNow('default', item.id);
      assert.equal(first.state, 'running');
      assert.equal(first.attempts, 1);

      f.finishRun(first.runId!, 'failed', { error: '第一次错误' });
      let occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'retrying');
      assert.equal(occurrence.attempts, 1);
      assert.equal(occurrence.nextRetryAt, f.now() + 1_000);
      assert.match(occurrence.reason ?? '', /第 1\/3 次尝试失败.*自动重试/);

      f.advance(999);
      await f.service.tick(f.now());
      assert.equal(f.store.automations.getOccurrence('default', first.id)?.state, 'retrying');

      f.setNow(occurrence.nextRetryAt!);
      await f.service.tick(f.now());
      occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'running');
      assert.equal(occurrence.attempts, 2);
      assert.equal(occurrence.nextRetryAt, undefined);
      assert.notEqual(occurrence.runId, first.runId);

      f.finishRun(occurrence.runId!, 'failed', { error: '第二次错误' });
      occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'retrying');
      assert.equal(occurrence.nextRetryAt, f.now() + 2_000);

      f.advance(2_000);
      await f.service.tick(f.now());
      occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'running');
      assert.equal(occurrence.attempts, 3);
      assert.equal(f.service.occurrences('default', item.id)[0]?.attempts, 3);

      f.finishRun(occurrence.runId!, 'failed', { error: '第三次错误' });
      occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'failed');
      assert.equal(occurrence.attempts, 3);
      assert.equal(occurrence.nextRetryAt, undefined);
      f.advance(60_000);
      await f.service.tick(f.now());
      assert.equal(f.store.automations.getOccurrence('default', first.id)?.attempts, 3);
    } finally {
      f.store.close();
    }
  });

  test('暂停自动化会终止等待中的重试', async () => {
    const f = setup();
    try {
      const item = f.create({
        name: '暂停测试',
        prompt: '处理消息',
        trigger: { type: 'manual' },
        retryPolicy: { maxAttempts: 3, backoffMs: 1_000, backoffMultiplier: 2 },
      });
      const first = f.service.runNow('default', item.id);
      f.finishRun(first.runId!, 'failed', { error: '失败' });
      const current = f.service.get('default', item.id);
      f.service.pause('default', item.id, current.revision);
      f.advance(1_000);
      await f.service.tick(f.now());
      const occurrence = f.store.automations.getOccurrence('default', first.id)!;
      assert.equal(occurrence.state, 'failed');
      assert.match(occurrence.reason ?? '', /停止自动重试/);
    } finally {
      f.store.close();
    }
  });

  test('错过的计划按配置的补跑窗口执行或跳过（0 表示不补跑）', async () => {
    const f = setup();
    try {
      const dueAt = f.now() + 10_000;
      const within = f.create({
        name: '窗口内补跑',
        prompt: '补跑',
        trigger: { type: 'once', at: dueAt },
        misfireGraceMs: 5_000,
      });
      const outside = f.create({
        name: '窗口外跳过',
        prompt: '跳过',
        trigger: { type: 'once', at: dueAt },
        misfireGraceMs: 500,
      });
      const disabled = f.create({
        name: '关闭补跑',
        prompt: '不补跑',
        trigger: { type: 'once', at: dueAt },
        misfireGraceMs: 0,
      });
      f.setNow(dueAt + 1_000);
      f.service.tickDue(f.now());
      const withinOcc = f.store.automations.occurrences('default', within.id)[0];
      assert.equal(withinOcc?.state, 'running');
      assert.equal(f.store.automations.occurrences('default', outside.id)[0]?.state, 'skipped');
      assert.equal(f.store.automations.occurrences('default', disabled.id)[0]?.state, 'skipped');
      assert.match(f.store.automations.occurrences('default', disabled.id)[0]?.reason ?? '', /已关闭补跑/);

      f.setNow(dueAt + 1_000);
      const lateItem = f.create({
        name: '超窗',
        prompt: '超窗',
        trigger: { type: 'once', at: dueAt + 20_000 },
        misfireGraceMs: 3_000,
      });
      f.setNow(dueAt + 25_000);
      f.service.tickDue(f.now());
      const lateOcc = f.store.automations.occurrences('default', lateItem.id)[0];
      assert.equal(lateOcc?.state, 'skipped');
      assert.match(lateOcc?.reason ?? '', /已超过 3 秒补跑窗口/);
    } finally {
      f.store.close();
    }
  });

  test('自动化工具 schema 暴露重试策略与补跑窗口', () => {
    const f = setup();
    try {
      const createTool = f.service.tools().find((tool) => tool.name === 'automation_create');
      const updateTool = f.service.tools().find((tool) => tool.name === 'automation_update');
      const createProps = createTool?.parameters.properties as Record<string, unknown>;
      const updateProps = updateTool?.parameters.properties as Record<string, { properties?: Record<string, unknown> }> | undefined;
      const patchProps = updateProps?.patch?.properties;
      assert.ok(createProps.retryPolicy);
      assert.ok(createProps.misfireGraceMs);
      assert.ok(patchProps?.retryPolicy);
      assert.ok(patchProps?.misfireGraceMs);
    } finally {
      f.store.close();
    }
  });
});
