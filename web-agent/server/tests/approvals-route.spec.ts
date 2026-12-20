import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { RouteDeps } from '../routes/shared';
import { ApprovalTokenRegistry, registerApprovalRoutes } from '../routes/approvals';

const approval = (id: string, sessionId?: string) => ({
  id,
  name: 'write_file',
  summary: id,
  ...(sessionId ? { sessionId } : {}),
  createdAt: 1,
  expiresAt: Date.now() + 60_000,
});

test('过期审批先比对凭据：错值仍判 invalid，不向持错值者泄露挂起状态', () => {
  const registry = new ApprovalTokenRegistry();
  const expired = registry.issue('a-expired', 's1', Date.now() - 1);
  assert.equal(registry.verify('a-expired', '0'.repeat(32)), 'invalid');
  assert.equal(registry.verify('a-expired', expired), 'expired');
});

test('GET /api/approvals 单次取审批并按唯一会话校验租户，不再全量列举会话', async () => {
  const pending = [approval('a1', 's1'), approval('a2', 's1'), approval('a3', 's2'), approval('a4')];
  let listCalls = 0;
  let listSessionsCalls = 0;
  let getSessionCalls = 0;
  const kernel = {
    plugins: {
      resolveService: (name: string) =>
        name === 'service:chat'
          ? {
              listApprovals: (sessionId?: string) => {
                if (!sessionId) listCalls += 1;
                return sessionId ? pending.filter((item) => item.sessionId === sessionId) : pending;
              },
            }
          : undefined,
    },
  } as unknown as Kernel;
  const store = {
    getSession: (id: string, tenantId: string) => {
      getSessionCalls += 1;
      return (id === 's1' && tenantId === 'default') || (id === 's2' && tenantId === 'other') ? { id } : undefined;
    },
    listSessions: () => {
      listSessionsCalls += 1;
      throw new Error('不应全量列举会话');
    },
  } as unknown as Store;
  const app = express();
  app.use(express.json());
  registerApprovalRoutes(app, { kernel, store } as RouteDeps);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.on('listening', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/approvals`);
    const body = (await response.json()) as { pending: { id: string }[] };
    assert.deepEqual(
      body.pending.map((item) => item.id),
      ['a1', 'a2', 'a4'],
    );
    assert.equal(listCalls, 1);
    assert.equal(listSessionsCalls, 0);
    assert.equal(getSessionCalls, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
