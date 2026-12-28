import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Kernel } from '../../kernel';
import { registerLocalEngineRoutes } from '../routes/local-engines';

interface ServiceState {
  snapshot?: () => unknown;
  probe?: (id: string) => Promise<unknown>;
}

function setup(initial: Record<string, unknown> = {}, service?: ServiceState) {
  const values = new Map<string, unknown>(Object.entries(initial));
  const writes: [string, unknown][][] = [];
  const state = {
    revision: 'r1',
    batchResult: true,
    failureCode: undefined as string | undefined,
    service,
  };
  const kernel = {
    config: {
      get: <T>(key: string, fallback?: T): T => (values.has(key) ? values.get(key) : fallback) as T,
      setPersistent: (key: string, value: unknown) => {
        values.set(key, value);
        writes.push([[key, value]]);
      },
      setPersistentBatch: (entries: readonly (readonly [string, unknown])[]) => {
        if (!state.batchResult) return false;
        writes.push(entries.map(([key, value]) => [key, value] as [string, unknown]));
        for (const [key, value] of entries) values.set(key, value);
        state.revision = `r${Number(state.revision.slice(1)) + 1}`;
        return true;
      },
      getPersistedRevision: () => state.revision,
      getPersistentFailureCode: () => state.failureCode,
    },
    plugins: { resolveService: (key: string) => (key === 'service:local-engines' ? state.service : undefined) },
  } as unknown as Kernel;
  const handlers = new Map<string, (req: unknown, res: unknown) => unknown>();
  const app = {
    get: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`GET ${path}`, handler), app),
    put: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`PUT ${path}`, handler), app),
    post: (path: string, handler: (req: unknown, res: unknown) => unknown) => (handlers.set(`POST ${path}`, handler), app),
  };
  registerLocalEngineRoutes(app as never, { kernel } as never);
  return { values, writes, state, handlers, kernel };
}

async function invoke(handlers: Map<string, (req: unknown, res: unknown) => unknown>, key: string, body?: unknown) {
  let status = 200;
  let result: unknown;
  const res = {
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (value: unknown) => {
      result = value;
      return res;
    },
  };
  await handlers.get(key)!({ body }, res);
  return { status, result };
}

const engineInput = {
  id: 'claude',
  displayName: 'Claude Code',
  enabled: true,
  allowWrite: false,
  command: 'claude',
  args: ['--output-format', 'json'],
  timeoutMs: 90_000,
  maxConcurrency: 3,
  minIntervalMs: 200,
  rateLimitCooldownMs: 30_000,
  maxQueue: 4,
  sessionResume: true,
};

describe('本地外部引擎 API', () => {
  test('GET 返回服务快照与运行状态，缺省字段由宿主补齐', async () => {
    const { handlers } = setup(
      {},
      {
        snapshot: () => ({
          engines: [
            {
              ...engineInput,
              args: ['--output-format'],
              status: {
                running: 1,
                queued: 2,
                maxConcurrency: 3,
                maxQueue: 4,
                minIntervalMs: 200,
                rateLimitCooldownMs: 30_000,
                cooldownRemainingMs: 0,
                nextStartInMs: 0,
              },
            },
          ],
          errors: ['忽略 1 个坏项'],
          enabled: 1,
          writable: 0,
        }),
      },
    );
    const { status, result } = await invoke(handlers, 'GET /api/local-engines');
    assert.equal(status, 200);
    const body = result as { revision: string; engines: { id: string; status?: { engineId: string; enabled: boolean } }[] };
    assert.equal(body.revision, 'r1');
    assert.equal(body.engines[0].id, 'claude');
    assert.equal(body.engines[0].status?.engineId, 'claude');
    assert.equal(body.engines[0].status?.enabled, true);
  });

  test('PUT 校验并持久化 externalAgents，revision 递增；过期 revision 返回 409', async () => {
    const { handlers, values, writes, state } = setup();
    const saved = await invoke(handlers, 'PUT /api/local-engines', { revision: 'r1', engines: [engineInput] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.result, { ok: true, revision: 'r2' });
    assert.equal(writes.length, 1);
    const persisted = values.get('externalAgents') as Record<string, unknown>[];
    assert.equal(persisted[0].id, 'claude');
    assert.equal(persisted[0].sessionResume, true);
    assert.equal(persisted[0].maxConcurrency, 3);
    assert.equal(persisted[0].protocol, 'jsonl');
    const stale = await invoke(handlers, 'PUT /api/local-engines', { revision: 'r1', engines: [] });
    assert.equal(stale.status, 409);
    assert.equal((stale.result as { revision: string }).revision, 'r2');
    assert.equal(writes.length, 1);
    state.batchResult = false;
    state.failureCode = 'io_error';
    const failed = await invoke(handlers, 'PUT /api/local-engines', { revision: 'r2', engines: [] });
    assert.equal(failed.status, 503);
    state.failureCode = 'concurrent_write';
    const conflict = await invoke(handlers, 'PUT /api/local-engines', { revision: 'r2', engines: [] });
    assert.equal(conflict.status, 409);
  });

  test('PUT 持久化 ACP 协议配置并在 GET 中回读', async () => {
    const { handlers, values } = setup();
    const saved = await invoke(handlers, 'PUT /api/local-engines', {
      revision: 'r1',
      engines: [{ ...engineInput, id: 'acp-agent', protocol: 'acp' }],
    });
    assert.equal(saved.status, 200);
    const persisted = values.get('externalAgents') as Record<string, unknown>[];
    assert.equal(persisted[0].protocol, 'acp');
    const listed = await invoke(handlers, 'GET /api/local-engines');
    const body = listed.result as { engines: { id: string; protocol?: string }[] };
    assert.equal(body.engines[0].protocol, 'acp');
  });

  test('PUT 拒绝重复 id、非法命令与非法数值，不写配置', async () => {
    const { handlers, writes } = setup();
    const duplicate = await invoke(handlers, 'PUT /api/local-engines', { engines: [engineInput, engineInput] });
    assert.equal(duplicate.status, 400);
    assert.match((duplicate.result as { error: string }).error, /重复/);
    const badCommand = await invoke(handlers, 'PUT /api/local-engines', {
      engines: [{ ...engineInput, command: 'node\nrm -rf' }],
    });
    assert.equal(badCommand.status, 400);
    const badNumber = await invoke(handlers, 'PUT /api/local-engines', {
      engines: [{ ...engineInput, maxConcurrency: 'many' }],
    });
    assert.equal(badNumber.status, 400);
    const notArray = await invoke(handlers, 'PUT /api/local-engines', { engines: {} });
    assert.equal(notArray.status, 400);
    const badProtocol = await invoke(handlers, 'PUT /api/local-engines', {
      engines: [{ ...engineInput, protocol: 'grpc' }],
    });
    assert.equal(badProtocol.status, 400);
    assert.match((badProtocol.result as { error: string }).error, /protocol 仅支持 jsonl 或 acp/);
    assert.equal(writes.length, 0);
  });

  test('POST probe 走宿主服务探测，缺失 id 返回 400', async () => {
    const probed: string[] = [];
    const { handlers } = setup(
      {},
      {
        probe: async (id: string) => {
          probed.push(id);
          return { ok: true, engineId: id, command: 'claude', resolvedPath: '/bin/claude', durationMs: 1, checkedAt: 1 };
        },
      },
    );
    const missing = await invoke(handlers, 'POST /api/local-engines/probe', {});
    assert.equal(missing.status, 400);
    const probe = await invoke(handlers, 'POST /api/local-engines/probe', { id: 'claude' });
    assert.equal(probe.status, 200);
    assert.equal((probe.result as { ok: boolean }).ok, true);
    assert.deepEqual(probed, ['claude']);
  });

  test('POST probe 在宿主服务缺失时回退到本机 PATH 探测', async () => {
    const { handlers } = setup({
      externalAgents: [
        { ...engineInput, id: 'node-engine', command: process.execPath, enabled: true },
        { ...engineInput, id: 'missing-engine', command: 'maharness-no-such-command-xyz', enabled: false },
      ],
    });
    const ok = await invoke(handlers, 'POST /api/local-engines/probe', { id: 'node-engine' });
    assert.equal(ok.status, 200);
    assert.equal((ok.result as { ok: boolean }).ok, true);
    assert.ok((ok.result as { resolvedPath?: string }).resolvedPath);
    const missing = await invoke(handlers, 'POST /api/local-engines/probe', { id: 'missing-engine' });
    assert.equal(missing.status, 200);
    assert.equal((missing.result as { ok: boolean }).ok, false);
    const unknown = await invoke(handlers, 'POST /api/local-engines/probe', { id: 'unknown' });
    assert.equal((unknown.result as { ok: boolean; error?: string }).ok, false);
    const fallbackList = await invoke(handlers, 'GET /api/local-engines');
    assert.equal((fallbackList.result as { engines: unknown[] }).engines.length, 2);
  });
});
