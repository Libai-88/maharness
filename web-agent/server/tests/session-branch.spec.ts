/** 会话分叉/导出：真实 Store 下验证对话复制、工具配对、租户隔离与导出格式。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { Store } from '../db';
import { registerSessionBranchRoutes } from '../routes/session-branch';
import type { RouteDeps } from '../routes/shared';

type Handler = (req: unknown, res: unknown) => unknown;
interface ResponseState {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  sent: string | undefined;
  contentType: string | undefined;
}

function routes(store: Store) {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, handler: Handler) => void handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: Handler) => void handlers.set(`POST ${path}`, handler),
  } as unknown as Express;
  registerSessionBranchRoutes(app, { store } as unknown as RouteDeps);
  return (key: string, req: Record<string, unknown>) => {
    const handler = handlers.get(key);
    assert.ok(handler, `路由未注册: ${key}`);
    const state: ResponseState = { status: 200, body: undefined, headers: {}, sent: undefined, contentType: undefined };
    const res = {
      status(code: number) {
        state.status = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
      setHeader(name: string, value: string) {
        state.headers[name.toLowerCase()] = value;
        return res;
      },
      type(value: string) {
        state.contentType = value;
        return res;
      },
      send(value: string) {
        state.sent = value;
        return res;
      },
    };
    handler(req, res);
    return state;
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-session-branch-'));
  const store = new Store(join(root, 'agent.db'));
  const call = routes(store);
  const cleanup = () => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { store, call, cleanup };
}

function seedConversation(store: Store) {
  const session = store.createSession('model-a', 'provider-a', 'default', '/tmp/workspace', 'ws-1', 'full');
  store.updateSession(session.id, { title: '原始会话', mode: 'plan', role: 'reviewer' });
  store.addMessage({ sessionId: session.id, role: 'system', content: '隐藏注入' });
  store.addMessage({ sessionId: session.id, role: 'user', content: '第一个问题' });
  store.addMessage({
    sessionId: session.id,
    role: 'assistant',
    content: null,
    toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
    traceId: 'run-old',
    tokensIn: 10,
    tokensOut: 2,
    cost: 0.5,
  });
  store.addMessage({ sessionId: session.id, role: 'tool', content: '工具结果', toolCallId: 'call-1', traceId: 'run-old' });
  store.addMessage({ sessionId: session.id, role: 'assistant', content: '第一个答复', traceId: 'run-old', tokensIn: 20 });
  const secondUser = store.addMessage({
    sessionId: session.id,
    role: 'user',
    content: '第二个问题',
    images: ['data:image/png;base64,AAAA'],
  });
  store.addMessage({ sessionId: session.id, role: 'assistant', content: '第二个答复', view: { kind: 'note' } });
  return { session, secondUser };
}

test('分叉默认复制整段对话：保留设置与工具配对，剥离旧运行 trace/成本，源会话不变', () => {
  const f = fixture();
  try {
    const { session } = seedConversation(f.store);
    const before = f.store.listMessages(session.id).map((m) => m.id);
    const res = f.call('POST /api/sessions/:id/fork', { params: { id: session.id }, body: {}, tenantId: 'default' });
    assert.equal(res.status, 200);
    const body = res.body as { session: Record<string, unknown>; messageCount: number };
    assert.equal(body.messageCount, 6);
    assert.notEqual(body.session.id, session.id);
    assert.equal(body.session.title, '原始会话 · 分支');
    assert.equal(body.session.model, 'model-a');
    assert.equal(body.session.provider, 'provider-a');
    assert.equal(body.session.workspace, '/tmp/workspace');
    assert.equal(body.session.workspaceId, 'ws-1');
    assert.equal(body.session.mode, 'plan');
    assert.equal(body.session.agentMode, 'full');
    assert.equal(body.session.role, 'reviewer');
    assert.deepEqual(
      f.store.listMessages(session.id).map((m) => m.id),
      before,
      '源会话消息不得被改动',
    );
    const copied = f.store.listMessages(body.session.id as string);
    assert.deepEqual(
      copied.map((m) => [m.role, m.content]),
      [
        ['user', '第一个问题'],
        ['assistant', null],
        ['tool', '工具结果'],
        ['assistant', '第一个答复'],
        ['user', '第二个问题'],
        ['assistant', '第二个答复'],
      ],
    );
    assert.equal(copied[1].toolCalls?.[0]?.id, 'call-1');
    assert.equal(copied[2].toolCallId, 'call-1');
    for (const message of copied) {
      assert.equal(message.traceId, undefined);
      assert.equal(message.tokensIn, 0);
      assert.equal(message.tokensOut, 0);
      assert.equal(message.cost, 0);
    }
    assert.deepEqual(copied[4].images, ['data:image/png;base64,AAAA']);
    assert.deepEqual(copied[5].view, { kind: 'note' });
  } finally {
    f.cleanup();
  }
});

test('指定消息边界：复制到该条可见消息（含），未见/隐藏消息返回 400，跨租户返回 404', () => {
  const f = fixture();
  try {
    const { session, secondUser } = seedConversation(f.store);
    const res = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: secondUser.id, title: '从第二问分叉' },
      tenantId: 'default',
    });
    assert.equal(res.status, 200);
    const body = res.body as { session: { id: string; title: string }; messageCount: number };
    assert.equal(body.messageCount, 5);
    assert.equal(body.session.title, '从第二问分叉');
    const copied = f.store.listMessages(body.session.id);
    assert.deepEqual(
      copied.map((m) => m.content),
      ['第一个问题', null, '工具结果', '第一个答复', '第二个问题'],
    );
    const toolMessage = f.store.listMessages(session.id).find((m) => m.role === 'tool');
    const hidden = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: toolMessage?.id },
      tenantId: 'default',
    });
    assert.equal(hidden.status, 400);
    assert.match(String((hidden.body as { error: string }).error), /只能从用户或助手消息分叉/);
    const missing = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: 'not-found' },
      tenantId: 'default',
    });
    assert.equal(missing.status, 400);
    const before = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: secondUser.id, boundary: 'before' },
      tenantId: 'default',
    });
    assert.equal(before.status, 200);
    const beforeBody = before.body as { session: { id: string }; messageCount: number };
    assert.equal(beforeBody.messageCount, 4);
    assert.deepEqual(
      f.store.listMessages(beforeBody.session.id).map((m) => m.content),
      ['第一个问题', null, '工具结果', '第一个答复'],
      'before 边界应排除目标用户消息，供编辑重发使用',
    );
    const firstUser = f.store.listMessages(session.id).find((m) => m.role === 'user');
    const empty = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: firstUser?.id, boundary: 'before' },
      tenantId: 'default',
    });
    assert.equal(empty.status, 200);
    assert.equal((empty.body as { messageCount: number }).messageCount, 0);
    const badBoundary = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { messageId: secondUser.id, boundary: 'after' },
      tenantId: 'default',
    });
    assert.equal(badBoundary.status, 400);
    assert.match(String((badBoundary.body as { error: string }).error), /分叉边界仅支持/);
    const beforeWithoutId = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: { boundary: 'before' },
      tenantId: 'default',
    });
    assert.equal(beforeWithoutId.status, 400);
    assert.match(String((beforeWithoutId.body as { error: string }).error), /before 边界必须指定消息 id/);
    const otherTenant = f.call('POST /api/sessions/:id/fork', {
      params: { id: session.id },
      body: {},
      tenantId: 'tenant-b',
    });
    assert.equal(otherTenant.status, 404);
  } finally {
    f.cleanup();
  }
});

test('导出 Markdown / JSON：仅包含可见对话与图片计数，租户隔离并校验格式', () => {
  const f = fixture();
  try {
    const { session } = seedConversation(f.store);
    const md = f.call('GET /api/sessions/:id/export', { params: { id: session.id }, query: { format: 'markdown' }, tenantId: 'default' });
    assert.equal(md.status, 200);
    assert.match(md.headers['content-disposition'], /attachment; filename="session-.*\.md"/);
    assert.match(md.contentType ?? '', /text\/markdown/);
    assert.match(md.sent ?? '', /^# 原始会话/m);
    assert.match(md.sent ?? '', /## 用户\n\n第一个问题/);
    assert.match(md.sent ?? '', /## 助手\n\n第一个答复/);
    assert.match(md.sent ?? '', /附图片 1 张/);
    assert.doesNotMatch(md.sent ?? '', /隐藏注入|工具结果/);
    const json = f.call('GET /api/sessions/:id/export', { params: { id: session.id }, query: { format: 'json' }, tenantId: 'default' });
    assert.equal(json.status, 200);
    const payload = JSON.parse(json.sent ?? '') as { format: string; session: { id: string }; messages: Array<{ role: string }> };
    assert.equal(payload.format, 'maharness.session.v1');
    assert.equal(payload.session.id, session.id);
    assert.deepEqual(
      payload.messages.map((m) => m.role),
      ['user', 'assistant', 'assistant', 'user', 'assistant'],
    );
    const bad = f.call('GET /api/sessions/:id/export', { params: { id: session.id }, query: { format: 'pdf' }, tenantId: 'default' });
    assert.equal(bad.status, 400);
    const cross = f.call('GET /api/sessions/:id/export', { params: { id: session.id }, query: {}, tenantId: 'tenant-b' });
    assert.equal(cross.status, 404);
  } finally {
    f.cleanup();
  }
});
