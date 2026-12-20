import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Store } from '../db';
import { Scheduler } from '../scheduler';

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

function setup(): { root: string; store: Store; file: string; sessionId: string } {
  const root = mkdtempSync(join(tmpdir(), 'mh-scheduler-'));
  roots.push(root);
  const store = new Store(join(root, 'agent.db'));
  const session = store.createSession('m');
  store.saveCheckpoint(session.id, 1, [{ role: 'user', content: 'continue' }], 'run-1');
  return { root, store, file: join(root, 'schedules.json'), sessionId: session.id };
}

describe('到点续跑调度器', () => {
  test('schema 9 旧库低于最低支持版本时拒绝打开', () => {
    const { root, store } = setup();
    store.close();
    const dbFile = join(root, 'agent.db');
    const raw = new Database(dbFile);
    raw.exec('DROP TABLE scheduled_recovery_jobs_v3; PRAGMA user_version=9');
    raw.close();
    assert.throws(() => new Store(dbFile), /低于最低支持的 15/);
    const untouched = new Database(dbFile, { readonly: true });
    try {
      assert.equal(untouched.pragma('user_version', { simple: true }), 9);
    } finally {
      untouched.close();
    }
  });

  test('旧 schedules.json 导入 SQLite 后归档源文件', () => {
    const { store, file, sessionId } = setup();
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: 'legacy-job',
            sessionId,
            runId: 'run-1',
            tenantId: 'default',
            dueAt: 2_000,
            state: 'done',
            attempts: 0,
            createdAt: 1_000,
            updatedAt: 1_000,
          },
        ],
      }),
      'utf8',
    );
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    assert.equal(scheduler.list()[0]?.id, 'legacy-job');
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(`${file}.migrated`), true);
    store.close();
  });

  test('显式定时恢复使用同一 RunService 并保留用户角色', async () => {
    const { store, file, sessionId } = setup();
    const calls: unknown[] = [];
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: (...args) => {
        calls.push(args);
        return {} as never;
      },
    });
    const job = scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', principalRole: 'readonly', dueAt: 1_000 });
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(calls, [['run', 'default', 'readonly']]);
    assert.equal(scheduler.list()[0]?.state, 'done');
    assert.equal(scheduler.list()[0]?.id, job.id);
    store.close();
  });

  test('恢复失败不自动重放，旧 checkpoint 不能执行', async () => {
    const { store, file, sessionId } = setup();
    let calls = 0;
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => {
        calls++;
        throw new Error('outcome unknown');
      },
    });
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });
    await scheduler.tick();
    await scheduler.tick();
    assert.equal(calls, 1);
    assert.equal(scheduler.list()[0]?.state, 'failed');
    scheduler.schedule({ sessionId, tenantId: 'default', dueAt: 1_000 });
    await scheduler.tick();
    assert.match(scheduler.list()[0]?.lastError ?? '', /checkpoint/);
    assert.equal(calls, 1);
    store.close();
  });

  test('服务重启后的定时任务需要用户手动恢复', async () => {
    const { store, file, sessionId } = setup();
    const first = new Scheduler(store, { file, now: () => 1_000 });
    first.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 2_000 });
    const restored = new Scheduler(store, { file, now: () => 3_000 });
    await restored.tick();
    assert.equal(restored.list()[0]?.state, 'failed');
    assert.match(restored.list()[0]?.lastError ?? '', /手动恢复/);
    store.close();
  });

  test('取消后不再执行', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    const job = scheduler.schedule({ sessionId, tenantId: 'default', dueAt: 1_000 });
    assert.equal(scheduler.cancel(job.id), true);
    await scheduler.tick();
    assert.equal(scheduler.list()[0]?.state, 'failed');
    store.close();
  });

  test('自动化轮询不阻塞到期恢复，tick 重入只派发一次', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    let releasePolling: (() => void) | undefined;
    const polling = new Promise<void>((resolve) => {
      releasePolling = resolve;
    });
    let resumes = 0;
    scheduler.attachAutomations({
      tickDue: () => polling,
      startPolling: () => undefined,
      stopPolling: () => undefined,
    } as never);
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => {
        resumes++;
        return {} as never;
      },
    });
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });

    const first = scheduler.tick();
    assert.equal(scheduler.tick(), first);
    releasePolling?.();
    await Promise.race([
      Promise.all([first, scheduler.tick()]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('自动化轮询阻塞了到期恢复')), 100)),
    ]);
    assert.equal(resumes, 1);
    assert.equal(scheduler.list()[0]?.state, 'done');
    store.close();
  });

  test('派发前取消的任务不会被恢复', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    let jobId = '';
    let resumes = 0;
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });
    const scheduled = scheduler.list()[0];
    assert.ok(scheduled);
    jobId = scheduled.id;
    scheduler.attachAutomations({
      tickDue: () => scheduler.cancel(jobId),
      startPolling: () => undefined,
      stopPolling: () => undefined,
    } as never);
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => {
        resumes++;
        return {} as never;
      },
    });
    await scheduler.tick();
    assert.equal(resumes, 0);
    assert.equal(scheduler.list()[0]?.lastError, 'cancelled');
    store.close();
  });

  test('停止时结束自动化轮询生命周期且不再派发', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, intervalMs: 250, now: () => 1_000 });
    const lifecycle: string[] = [];
    let resumes = 0;
    scheduler.attachAutomations({
      tickDue: () => undefined,
      startPolling: () => lifecycle.push('start'),
      stopPolling: () => lifecycle.push('stop'),
    } as never);
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => {
        resumes++;
        return {} as never;
      },
    });
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });
    scheduler.start();
    scheduler.stop();
    await scheduler.tick();
    assert.deepEqual(lifecycle, ['start', 'stop']);
    assert.equal(resumes, 0);
    assert.equal(scheduler.list()[0]?.state, 'pending');
    store.close();
  });

  test('shutdown 先停止再等待在途轮询，停止后不再派发', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    const lifecycle: string[] = [];
    let releasePolling: (() => void) | undefined;
    const polling = new Promise<void>((resolve) => {
      releasePolling = resolve;
    });
    scheduler.attachAutomations({
      tickDue: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => lifecycle.push('stop'),
      waitForPolling: () => {
        lifecycle.push('wait');
        return polling;
      },
    });
    let resumes = 0;
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => {
        resumes++;
        return {} as never;
      },
    });
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });

    let settled = false;
    const shutdown = scheduler.shutdown().then(() => {
      settled = true;
    });
    assert.deepEqual(lifecycle, ['stop', 'wait']);
    await scheduler.tick();
    assert.equal(resumes, 0);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(settled, false);
    releasePolling?.();
    await shutdown;
    assert.equal(settled, true);
    assert.equal(scheduler.list()[0]?.state, 'pending');
    store.close();
  });

  test('shutdown 等待在途自动化派发且重复调用共享结果', async () => {
    const { store, file, sessionId } = setup();
    const scheduler = new Scheduler(store, { file, now: () => 1_000 });
    let releaseDue: (() => void) | undefined;
    const dueTask = new Promise<void>((resolve) => {
      releaseDue = resolve;
    });
    let stopCalls = 0;
    scheduler.attachAutomations({
      tickDue: () => dueTask,
      startPolling: () => undefined,
      stopPolling: () => {
        stopCalls++;
      },
    });
    scheduler.attach({
      get: () => ({ id: 'run', sessionId }) as never,
      resume: () => ({}) as never,
    });
    scheduler.schedule({ sessionId, runId: 'run', tenantId: 'default', dueAt: 1_000 });

    const tick = scheduler.tick();
    await Promise.resolve();
    const first = scheduler.shutdown();
    const second = scheduler.shutdown();
    assert.equal(first, second);
    assert.equal(stopCalls, 1);
    let settled = false;
    void first.then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(settled, false);
    releaseDue?.();
    await Promise.all([first, second, tick]);
    assert.equal(settled, true);
    store.close();
  });
});
