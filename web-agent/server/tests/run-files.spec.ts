import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Express } from 'express';
import { registerRunFileRoutes, type RunRouteContext } from '../routes/run-files';
import type { RunService } from '../run-service';
import type { RouteDeps } from '../routes/shared';

type Handler = (req: unknown, res: unknown, next: (error?: unknown) => void) => unknown;

function harness(options: { run?: Record<string, unknown>; snapshots?: Record<string, unknown>; undoEnabled?: boolean } = {}) {
  const handlers = new Map<string, Handler>();
  const events: unknown[] = [];
  const app = {
    get: (path: string, handler: Handler) => handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: Handler) => handlers.set(`POST ${path}`, handler),
  } as unknown as Express;
  const service = {
    get: () => ({ id: 'r1', status: 'completed', harnessProfile: 'freehand', authorization: { workspace: 'C:/w' }, ...options.run }),
    publish: (event: unknown) => events.push(event),
  } as unknown as RunService;
  const deps = {
    kernel: { config: { get: (_key: string, fallback: unknown) => options.undoEnabled ?? fallback } },
    workspaceSnapshots: options.snapshots,
    store: { runs: { append: (...args: unknown[]) => ({ type: 'files_rewound', args }) } },
  } as unknown as RouteDeps;
  const ctx: RunRouteContext = {
    wrap: (fn) => (req, res, next) => Promise.resolve(fn(req as never, res as never)).catch(next),
    id: () => 'r1',
  };
  registerRunFileRoutes(app, deps, service, ctx);
  const call = async (method: 'GET' | 'POST', path: string, req: Record<string, unknown> = {}) => {
    const handler = handlers.get(`${method} ${path}`);
    assert.ok(handler, `route missing: ${method} ${path}`);
    let payload: unknown;
    const res = {
      status(code: number) {
        return {
          json(body: unknown) {
            payload = { status: code, body };
            return payload;
          },
        };
      },
      json(body: unknown) {
        payload = body;
        return body;
      },
    };
    let failure: unknown;
    await handler({ params: { id: 'r1' }, body: {}, ...req }, res, (error) => {
      failure = error;
    });
    return { payload, failure };
  };
  return { call, events };
}

describe('run file routes', () => {
  it('子任务拒绝独立回滚', async () => {
    const { call } = harness({ run: { parentId: 'p1' }, snapshots: {} });
    const result = await call('GET', '/api/v2/runs/:id/file-turns');
    assert.equal((result.failure as { code?: string }).code, 'CHILD_RUN_FILES');
  });

  it('只读角色拒绝写回滚', async () => {
    const { call } = harness({ snapshots: {} });
    const result = await call('POST', '/api/v2/runs/:id/file-rewind', { apiRole: 'readonly' });
    assert.equal((result.failure as { code?: string }).code, 'USER_AUTHORIZATION_REQUIRED');
  });

  it('运行中拒绝回滚，非法轮次返回 400', async () => {
    const active = harness({ run: { status: 'running' }, snapshots: {} });
    assert.equal(((await active.call('POST', '/api/v2/runs/:id/file-rewind')).failure as { code?: string }).code, 'RUN_ACTIVE');
    const invalid = harness({ snapshots: {} });
    assert.equal(
      ((await invalid.call('POST', '/api/v2/runs/:id/file-rewind', { body: { turn: -1 } })).failure as { code?: string }).code,
      'INVALID_TURN',
    );
  });

  it('文件回滚未启用时 enabled 为 false', async () => {
    const snapshots = { list: async () => ({ enabled: true, turns: [] }) };
    const { call } = harness({ snapshots, undoEnabled: false });
    assert.deepEqual((await call('GET', '/api/v2/runs/:id/file-turns')).payload, {
      enabled: false,
      turns: [],
      reason: '文件回滚未启用',
    });
  });

  it('文件回滚未启用时写接口也拒绝', async () => {
    let planned = false;
    const snapshots = {
      plan: async () => {
        planned = true;
        return { runId: 'r1', turn: 0, baselineTurn: 0, changes: [], conflicts: [], skipped: [], complete: true };
      },
      apply: async () => {
        planned = true;
        return { runId: 'r1', turn: 0, baselineTurn: 0, changes: [], conflicts: [], skipped: [], complete: true };
      },
    };
    const { call } = harness({ snapshots, undoEnabled: false });
    const result = await call('POST', '/api/v2/runs/:id/file-rewind', { body: { turn: 0, dryRun: false } });
    assert.equal((result.failure as { code?: string }).code, 'FILE_UNDO_DISABLED');
    assert.equal(planned, false);
  });

  it('默认 dry-run 返回计划，确认执行才发布 files_rewound', async () => {
    const plan = { runId: 'r1', turn: 0, baselineTurn: 0, changes: [], conflicts: [], skipped: [], complete: true };
    let applied = 0;
    const snapshots = {
      list: async () => ({ enabled: true, turns: [] }),
      plan: async () => plan,
      apply: async () => {
        applied++;
        return { ...plan, restored: 1, deleted: 0, merged: 1 };
      },
    };
    const { call, events } = harness({ snapshots });
    assert.deepEqual((await call('GET', '/api/v2/runs/:id/file-turns')).payload, { enabled: true, turns: [] });
    const dry = await call('POST', '/api/v2/runs/:id/file-rewind', { body: { turn: 0 } });
    assert.equal((dry.payload as { dryRun: boolean }).dryRun, true);
    assert.equal(applied, 0);
    const appliedResult = await call('POST', '/api/v2/runs/:id/file-rewind', { body: { turn: 0, dryRun: false } });
    assert.equal((appliedResult.payload as { restored: number }).restored, 1);
    assert.equal((appliedResult.payload as { merged: number }).merged, 1);
    assert.equal(events.length, 1);
    assert.equal((events[0] as { args: [string, string, { merged: number }] }).args[2].merged, 1);
  });

  it('冲突返回 409 与 plan，不写事件', async () => {
    const plan = {
      runId: 'r1',
      turn: 0,
      baselineTurn: 0,
      changes: [],
      conflicts: [{ path: 'a', reason: 'manual-change' as const }],
      skipped: [],
      complete: false,
    };
    const { call, events } = harness({
      snapshots: {
        apply: async () => {
          throw new (await import('../store/workspace-snapshots')).SnapshotConflictError(plan);
        },
      },
    });
    const result = await call('POST', '/api/v2/runs/:id/file-rewind', { body: { turn: 0, dryRun: false } });
    assert.equal((result.payload as { status: number }).status, 409);
    assert.equal(events.length, 0);
  });
});
