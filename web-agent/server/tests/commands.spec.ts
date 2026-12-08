import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommandRoutes } from '../routes/commands';

function setup() {
  let handler: ((req: unknown, res: unknown) => unknown) | undefined;
  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  const app = {
    get: (path: string) => {
      if (path === '/api/commands/list') return app;
      return app;
    },
    post: (path: string, next: typeof handler) => {
      if (path === '/api/commands') handler = next;
      return app;
    },
  };
  const kernel = {
    plugins: {
      resolveService: (name: string) =>
        name === 'service:chat'
          ? { providers: [{ id: 'other', label: 'OTHER', defaultModel: 'other-model', protocol: 'openai' }] }
          : undefined,
    },
  };
  const store = {
    getSession: () => ({ id: 'session-1' }),
    updateSession: (id: string, patch: Record<string, unknown>) => updates.push({ id, patch }),
  };
  registerCommandRoutes(app as never, { kernel, store } as never);
  if (!handler) throw new Error('命令路由未注册');
  return { handler, updates };
}

async function invoke(handler: (req: unknown, res: unknown) => unknown, body: unknown) {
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
  await handler({ body }, res);
  return { status, result };
}

describe('/model 命令', () => {
  test('切换模型时同时保存 provider，避免会话指向旧供应商', async () => {
    const routes = setup();
    const response = await invoke(routes.handler, { input: '/model other', sessionId: 'session-1' });
    assert.equal(response.status, 200);
    assert.deepEqual(routes.updates, [{ id: 'session-1', patch: { model: 'other-model', provider: 'other' } }]);
    assert.deepEqual((response.result as { data: unknown }).data, {
      action: 'set_model',
      provider: 'other',
      model: 'other-model',
    });
  });

  test('找不到模型时不写入会话', async () => {
    const routes = setup();
    const response = await invoke(routes.handler, { input: '/model missing', sessionId: 'session-1' });
    assert.equal(response.status, 400);
    assert.equal(routes.updates.length, 0);
  });
});
