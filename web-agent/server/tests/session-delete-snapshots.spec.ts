/** 会话删除必须先落库再清理快照；失败不得误删，成功只清本租户实际删除的 run。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { registerSessionRoutes } from '../routes/sessions';
import type { RouteDeps } from '../routes/shared';
import { WorkspaceSnapshots } from '../store/workspace-snapshots';

type Handler = (req: unknown, res: unknown) => unknown;
type CallResult = { status: number; body: unknown };

interface SessionRow {
  id: string;
  tenantId: string;
}

interface RunRow {
  id: string;
  sessionId: string;
  tenantId: string;
}

class TestStore {
  readonly sessions = new Map<string, SessionRow>();
  readonly runsBySession = new Map<string, RunRow[]>();
  readonly active = new Set<string>();
  readonly deleted: string[] = [];

  getSession(id: string, tenantId: string): SessionRow | undefined {
    const session = this.sessions.get(id);
    return session?.tenantId === tenantId ? session : undefined;
  }

  readonly runs = {
    list: (tenantId: string, sessionId?: string): RunRow[] =>
      sessionId ? (this.runsBySession.get(sessionId) ?? []).filter((run) => run.tenantId === tenantId) : [],
  };

  deleteSessions(ids: string[], tenantId: string): number {
    const allowed = ids.filter((id) => this.sessions.get(id)?.tenantId === tenantId);
    if (allowed.some((id) => this.active.has(id))) throw new Error('该会话有活动任务，请先停止任务');
    for (const id of allowed) {
      this.sessions.delete(id);
      this.deleted.push(id);
    }
    return allowed.length;
  }
}

class RecordingSnapshots extends WorkspaceSnapshots {
  readonly disposed: string[] = [];
  fail = false;

  constructor(
    private readonly snapshotRoot: string,
    dataDir: string,
  ) {
    super({ dataDir, projectRoot: dataDir });
  }

  override disposeRun(runId: string): Promise<void> {
    this.disposed.push(runId);
    if (this.fail) return Promise.reject(new Error('snapshot cleanup busy'));
    rmSync(join(this.snapshotRoot, runId), { recursive: true, force: true });
    return Promise.resolve();
  }
}

function sessionRoutes(deps: RouteDeps) {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, handler: Handler) => void handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: Handler) => void handlers.set(`POST ${path}`, handler),
    patch: (path: string, handler: Handler) => void handlers.set(`PATCH ${path}`, handler),
    delete: (path: string, handler: Handler) => void handlers.set(`DELETE ${path}`, handler),
  } as unknown as Express;
  registerSessionRoutes(app, deps);
  return async (key: string, req: Record<string, unknown>) => {
    const handler = handlers.get(key);
    assert.ok(handler, `路由未注册: ${key}`);
    const result: CallResult = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        result.status = code;
        return res;
      },
      json(body: unknown) {
        result.body = body;
        return res;
      },
    };
    try {
      await handler(req, res);
      return { result, failure: undefined };
    } catch (failure) {
      return { result, failure };
    }
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-session-delete-snapshots-'));
  const dataDir = join(root, 'data');
  const snapshotRoot = join(dataDir, 'workspace-snapshots');
  mkdirSync(snapshotRoot, { recursive: true });
  const store = new TestStore();
  const snapshots = new RecordingSnapshots(snapshotRoot, dataDir);
  const deps = { store, workspaceSnapshots: snapshots } as unknown as RouteDeps;
  const call = sessionRoutes(deps);
  const runDir = (runId: string) => join(snapshotRoot, runId);
  const addSession = (id: string, tenantId: string, runId?: string) => {
    store.sessions.set(id, { id, tenantId });
    if (!runId) return;
    store.runsBySession.set(id, [{ id: runId, sessionId: id, tenantId }]);
    mkdirSync(runDir(runId), { recursive: true });
    writeFileSync(join(runDir(runId), 'marker'), 'snapshot', 'utf8');
  };
  return { root, store, snapshots, call, runDir, addSession };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('活动任务拒绝删除时不清理快照，单删与批删均如此', async () => {
  const f = fixture();
  try {
    f.addSession('busy', 'tenant-a', 'run-busy');
    f.addSession('idle', 'tenant-a', 'run-idle');
    f.store.active.add('busy');

    const single = await f.call('DELETE /api/sessions/:id', { params: { id: 'busy' }, tenantId: 'tenant-a' });
    assert.match((single.failure as Error).message, /活动任务/);
    assert.deepEqual(f.snapshots.disposed, []);
    assert.equal(existsSync(f.runDir('run-busy')), true);
    assert.equal(f.store.sessions.has('busy'), true);

    const batch = await f.call('POST /api/sessions/batch-delete', {
      body: { ids: ['busy', 'idle'] },
      tenantId: 'tenant-a',
    });
    assert.match((batch.failure as Error).message, /活动任务/);
    assert.deepEqual(f.snapshots.disposed, []);
    assert.equal(existsSync(f.runDir('run-idle')), true);
    assert.equal(f.store.sessions.has('idle'), true);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('批量删除成功后只清理本租户实际删除会话的 run 快照', async () => {
  const f = fixture();
  try {
    f.addSession('a1', 'tenant-a', 'run-a1');
    f.addSession('a2', 'tenant-a', 'run-a2');
    f.addSession('b1', 'tenant-b', 'run-b1');

    const result = await f.call('POST /api/sessions/batch-delete', {
      body: { ids: ['a1', 'b1', 'missing'] },
      tenantId: 'tenant-a',
    });
    assert.equal(result.failure, undefined);
    assert.deepEqual(result.result.body, { ok: true, removed: 1 });
    await tick();

    assert.deepEqual(f.snapshots.disposed, ['run-a1']);
    assert.equal(existsSync(f.runDir('run-a1')), false);
    assert.equal(existsSync(f.runDir('run-a2')), true);
    assert.equal(existsSync(f.runDir('run-b1')), true);
    assert.equal(f.store.sessions.has('a1'), false);
    assert.equal(f.store.sessions.has('a2'), true);
    assert.equal(f.store.sessions.has('b1'), true);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('单会话删除成功后清理该会话的 run 快照', async () => {
  const f = fixture();
  try {
    f.addSession('s1', 'tenant-a', 'run-s1');
    const result = await f.call('DELETE /api/sessions/:id', { params: { id: 's1' }, tenantId: 'tenant-a' });
    assert.equal(result.failure, undefined);
    assert.deepEqual(result.result.body, { ok: true });
    await tick();
    assert.deepEqual(f.snapshots.disposed, ['run-s1']);
    assert.equal(existsSync(f.runDir('run-s1')), false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('异步清理失败不影响已完成的删除，残留快照可由既有 prune 清理', async () => {
  const f = fixture();
  try {
    f.addSession('s1', 'tenant-a', 'run-s1');
    f.snapshots.fail = true;
    const old = new Date(Date.now() - 60_000);
    utimesSync(f.runDir('run-s1'), old, old);

    const result = await f.call('DELETE /api/sessions/:id', { params: { id: 's1' }, tenantId: 'tenant-a' });
    assert.equal(result.failure, undefined);
    assert.deepEqual(result.result.body, { ok: true });
    await tick();

    assert.deepEqual(f.snapshots.disposed, ['run-s1']);
    assert.equal(f.store.sessions.has('s1'), false, '快照清理失败不得回滚数据库删除');
    assert.equal(existsSync(f.runDir('run-s1')), true, '清理失败时保留目录，供周期 prune 重试');
    assert.equal(f.snapshots.pruneOlderThan(0), 1);
    assert.equal(existsSync(f.runDir('run-s1')), false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
