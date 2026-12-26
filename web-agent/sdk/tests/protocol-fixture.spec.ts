import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MaharnessClient, runHeadless, type ApprovalRequest } from '../index';

interface FixtureFrame {
  id: number;
  event: string;
  data: Record<string, unknown>;
}

interface AgentProtocolFixture {
  runId: string;
  sessionId: string;
  frames: FixtureFrame[];
  terminalRun: Record<string, unknown>;
}

const fixture = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/agent-protocol-v1.json', import.meta.url), 'utf8'),
) as AgentProtocolFixture;

function fixtureSse(): string {
  return fixture.frames.map((f) => `id: ${f.id}\nevent: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`).join('');
}

function sseResponse(body: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

function stubFixtureServer(options: { getRunStatus?: string } = {}) {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, method, headers, body });
    if (url.endsWith('/events')) return sseResponse(fixtureSse());
    if (url.includes('/api/approvals/')) return Response.json({ ok: true });
    if (url.endsWith('/messages')) return Response.json({ messageId: 'msg-fixture-1' });
    if (url.endsWith('/api/sessions')) return Response.json({ id: fixture.sessionId });
    if (url.endsWith(`/api/v2/sessions/${fixture.sessionId}/runs`)) {
      return Response.json({ runId: fixture.runId, run: { ...fixture.terminalRun, status: 'running' } }, { status: 202 });
    }
    if (url.endsWith(`/api/v2/runs/${fixture.runId}`)) {
      const terminal = { ...fixture.terminalRun, ...(options.getRunStatus ? { status: options.getRunStatus } : {}) };
      return Response.json(terminal);
    }
    return Response.json({ error: `unexpected ${method} ${url}` }, { status: 404 });
  };
  const client = new MaharnessClient({ baseUrl: 'http://fixture.local', fetchImpl });
  return { client, calls };
}

test('共享协议 fixture：SDK 带 onApproval 回传审批后继续消费同一事件流', async () => {
  const { client, calls } = stubFixtureServer();
  const seen: string[] = [];
  const approvals: ApprovalRequest[] = [];
  const result = await runHeadless(client, {
    prompt: '更新 README',
    model: 'fixture-model',
    provider: 'fixture-provider',
    maxTurns: 4,
    budgetUsd: 0.5,
    budgetPolicy: 'enforce',
    onApproval: (request) => {
      approvals.push(request);
      return 'approve';
    },
    onEvent: (event) => seen.push(event.type),
  });

  assert.deepEqual(
    seen,
    fixture.frames.map((f) => f.event),
  );
  assert.deepEqual(approvals, [
    {
      id: 'ap-fixture-1',
      name: 'write_file',
      summary: '写入 README.md',
      approvalToken: 'tok-fixture-1',
      createdAt: 1766721600000,
      expiresAt: 1766725200000,
      runId: fixture.runId,
    },
  ]);
  const startCall = calls.find((c) => c.url.endsWith(`/api/v2/sessions/${fixture.sessionId}/runs`));
  assert.equal(startCall?.body?.maxTurns, 4);
  assert.equal(startCall?.body?.budgetUsd, 0.5);
  assert.equal(startCall?.body?.budgetPolicy, 'enforce');
  const approvalCall = calls.find((c) => c.url.endsWith('/api/approvals/ap-fixture-1'));
  assert.equal(approvalCall?.method, 'POST');
  assert.deepEqual(approvalCall?.body, { approved: true, approvalToken: 'tok-fixture-1' });
  assert.equal(result.status, 'completed');
  assert.equal(result.answer, '已完成修改');
  assert.equal(result.eventCount, fixture.frames.length);
  assert.equal(result.lastCursor, fixture.frames[fixture.frames.length - 1].id);
  assert.deepEqual(result.pendingApprovals, []);
});

test('共享协议 fixture：无回调时遇到审批停在 waiting_approval 且不回传审批', async () => {
  const { client, calls } = stubFixtureServer({ getRunStatus: 'waiting_approval' });
  const result = await runHeadless(client, {
    prompt: '更新 README',
    model: 'fixture-model',
    provider: 'fixture-provider',
  });
  assert.equal(result.status, 'waiting_approval');
  assert.equal(result.eventCount, 5);
  assert.equal(result.lastCursor, 5);
  assert.equal(result.pendingApprovals.length, 1);
  assert.equal(result.pendingApprovals[0].approvalToken, 'tok-fixture-1');
  assert.equal(
    calls.some((c) => c.url.includes('/api/approvals/')),
    false,
  );
});

test('answerUserInput 以幂等键补充运行输入', async () => {
  const { client, calls } = stubFixtureServer();
  const result = await client.answerUserInput(fixture.runId, '只改标题', 'key-fixture-1');
  assert.deepEqual(result, { messageId: 'msg-fixture-1' });
  const call = calls.find((c) => c.url.endsWith(`/api/v2/runs/${fixture.runId}/messages`));
  assert.equal(call?.method, 'POST');
  assert.equal(call?.headers['Idempotency-Key'], 'key-fixture-1');
  assert.deepEqual(call?.body, { message: '只改标题' });
});
