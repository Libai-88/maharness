import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSse } from '../sse';
import { MaharnessApiError, MaharnessClient } from '../client';
import { runHeadless, type HeadlessClient } from '../headless';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

test('readSse 处理分包、CRLF、注释和多行 data', async () => {
  const stream = streamOf([': heartbeat\r\n\r\nid: 1\r\nevent: state\r\ndata: {"a":', '1}\r\n\r\nid: 2\ndata: line1\ndata: line2\n\n']);
  const frames = await collect(readSse(stream));
  assert.deepEqual(
    frames.map((frame) => ({ id: frame.id, event: frame.event, data: frame.data })),
    [
      { id: '1', event: 'state', data: '{"a":1}' },
      { id: '2', event: undefined, data: 'line1\nline2' },
    ],
  );
});

test('readSse 在流结束时 flush 残余 UTF-8 字节并保留无空行结尾的帧', async () => {
  const encoder = new TextEncoder();
  const complete = encoder.encode('id: 1\ndata: ');
  const partial = new Uint8Array([0xe4, 0xbd]);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(complete);
      controller.enqueue(partial);
      controller.close();
    },
  });
  const frames = await collect(readSse(stream));
  assert.deepEqual(frames, [{ id: '1', data: '\ufffd' }]);
});

test('readSse 在 AbortSignal 触发时取消挂起的 read 并立即结束', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const ac = new AbortController();
  const running = collect(readSse(stream, ac.signal));
  await new Promise((resolve) => setTimeout(resolve, 0));
  ac.abort();
  const frames = await Promise.race([
    running,
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('readSse 未响应取消')), 200)),
  ]);
  assert.deepEqual(frames, []);
  assert.equal(cancelled, true);
});

test('MaharnessClient 发送幂等键、鉴权头与 Last-Event-ID 并解析事件', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/events')) {
      return new Response(
        streamOf(['id: 7\nevent: state\ndata: {"status":"running"}\n\n', 'id: 8\nevent: answer\ndata: {"text":"hi"}\n\n']),
        {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        },
      );
    }
    return new Response(JSON.stringify({ runId: 'run-1', run: { id: 'run-1', status: 'running' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const client = new MaharnessClient({ baseUrl: 'http://127.0.0.1:9/', headers: { Authorization: 'Bearer t' }, fetchImpl });
  const started = await client.startRun('s 1', 'hello', { requestKey: 'req-1', agentMode: 'minimal' });
  assert.equal(started.runId, 'run-1');
  assert.equal(calls[0].url, 'http://127.0.0.1:9/api/v2/sessions/s%201/runs');
  assert.equal((calls[0].init.headers as Record<string, string>)['Idempotency-Key'], 'req-1');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer t');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { message: 'hello', agentMode: 'minimal' });

  const events = await collect(client.events('run-1', 6));
  assert.deepEqual(events, [
    { runId: 'run-1', seq: 7, type: 'state', data: { status: 'running' } },
    { runId: 'run-1', seq: 8, type: 'answer', data: { text: 'hi' } },
  ]);
  const headers = calls[1].init.headers as Record<string, string>;
  assert.equal(headers['Last-Event-ID'], '6');
  assert.equal(headers.Accept, 'text/event-stream');
});

test('MaharnessClient 错误响应抛出带状态码与错误码的 MaharnessApiError', async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ code: 'forbidden_approval', error: 'nope' }), { status: 403 })) as typeof fetch;
  const client = new MaharnessClient({ baseUrl: 'http://x', fetchImpl });
  await assert.rejects(
    () => client.respondApproval('a1', true),
    (error: unknown) =>
      error instanceof MaharnessApiError && error.status === 403 && error.code === 'forbidden_approval' && error.message === 'nope',
  );
});

function fakeHeadlessClient(options: {
  events: { seq: number; type: string; data: Record<string, unknown> }[];
  run: Record<string, unknown>;
}) {
  const calls: string[] = [];
  const client = {
    createSession: async (input: unknown) => {
      calls.push(`createSession:${JSON.stringify(input)}`);
      return { id: 's1' };
    },
    startRun: async (_sessionId: string, _message: string, runOptions?: unknown) => {
      calls.push(`startRun:${JSON.stringify(runOptions ?? {})}`);
      return { runId: 'r1', run: { id: 'r1', status: 'running' } };
    },
    getRun: async () => {
      calls.push('getRun');
      return options.run;
    },
    events: async function* () {
      calls.push('events');
      for (const event of options.events) yield { runId: 'r1', ...event };
    },
    respondApproval: () => {
      calls.push('respondApproval');
      throw new Error('headless 不应自动审批');
    },
    respondCard: async (cardId: string, decision: unknown, options?: { cardToken?: string; idempotencyKey?: string }) => {
      calls.push(`respondCard:${cardId}:${JSON.stringify(decision)}:${options?.cardToken ?? ''}:${options?.idempotencyKey ?? ''}`);
      return { ok: true };
    },
  };
  return { client, calls };
}

test('runHeadless 遇到 active 审批返回 waiting_approval，不批准也不取消', async () => {
  const { client, calls } = fakeHeadlessClient({
    events: [
      { seq: 1, type: 'state', data: { status: 'running' } },
      { seq: 2, type: 'approval_required', data: { active: true, approvalId: 'ap1', summary: '写文件' } },
      { seq: 3, type: 'answer', data: { text: '不应消费' } },
    ],
    run: { id: 'r1', status: 'waiting_approval' },
  });
  const result = await runHeadless(client as unknown as HeadlessClient, { prompt: 'do', model: 'm', provider: 'p' });
  assert.equal(result.status, 'waiting_approval');
  assert.equal(result.eventCount, 2);
  assert.equal(result.lastCursor, 2);
  assert.deepEqual(result.pendingApprovals, [{ id: 'ap1', summary: '写文件' }]);
  assert.equal(calls.includes('respondApproval'), false);
  assert.equal(
    calls.some((call) => call.includes('cancel')),
    false,
  );
});

test('runHeadless 流未带终态时以 getRun 兜底并复用已有 session', async () => {
  const seen: string[] = [];
  const { client, calls } = fakeHeadlessClient({
    events: [{ seq: 4, type: 'state', data: { status: 'running' } }],
    run: { id: 'r1', status: 'completed', answer: 'done' },
  });
  const result = await runHeadless(client as unknown as HeadlessClient, {
    prompt: 'do',
    model: 'm',
    provider: 'p',
    sessionId: 'existing',
    onEvent: (event) => seen.push(`${event.seq}:${event.type}`),
  });
  assert.equal(result.sessionId, 'existing');
  assert.equal(result.status, 'completed');
  assert.equal(result.answer, 'done');
  assert.deepEqual(seen, ['4:state']);
  assert.equal(
    calls.some((call) => call.startsWith('createSession')),
    false,
  );
  assert.equal(calls.includes('getRun'), true);
});

test('runHeadless 遵守 maxEvents 上限并保留审批摘要缺省', async () => {
  const { client } = fakeHeadlessClient({
    events: [
      { seq: 1, type: 'state', data: {} },
      { seq: 2, type: 'state', data: {} },
      { seq: 3, type: 'approval_required', data: { active: true, approvalId: 'ap2' } },
    ],
    run: { id: 'r1', status: 'completed', answer: 'ok' },
  });
  const result = await runHeadless(client as unknown as HeadlessClient, { prompt: 'do', model: 'm', provider: 'p', maxEvents: 2 });
  assert.equal(result.eventCount, 2);
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.pendingApprovals, []);
  assert.deepEqual(result.pendingCards, []);
});

test('MaharnessClient：卡片列表查询、respondCard 统一映射与请求头、secret 请求', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ ok: true, card: { id: 'c1', status: 'pending' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const client = new MaharnessClient({ baseUrl: 'http://127.0.0.1:9', headers: { Authorization: 'Bearer t' }, fetchImpl });
  await client.listCards({ sessionId: 's 1', kind: 'question', status: 'all' });
  assert.equal(calls[0].url, 'http://127.0.0.1:9/api/cards?sessionId=s+1&kind=question&status=all');
  assert.equal(calls[0].init.method ?? 'GET', 'GET');

  await client.respondCard('card_1', { action: 'answer', optionId: 'opt_1', text: '补充' }, { cardToken: 'tok', idempotencyKey: 'k1' });
  assert.equal(calls[1].url, 'http://127.0.0.1:9/api/cards/card_1/respond');
  assert.equal(calls[1].init.method, 'POST');
  assert.equal((calls[1].init.headers as Record<string, string>)['x-maharness-card-token'], 'tok');
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
    idempotencyKey: 'k1',
    answer: { optionId: 'opt_1', text: '补充' },
  });

  await client.respondCard('card_2', { action: 'submit', value: 'ghp_secret_value' }, { cardToken: 'tok2' });
  const submitBody = JSON.parse(String(calls[2].init.body)) as { idempotencyKey: string; value: string };
  assert.equal(submitBody.value, 'ghp_secret_value');
  assert.ok(submitBody.idempotencyKey.length >= 8, '未显式提供幂等键时自动生成');
  assert.equal((calls[2].init.headers as Record<string, string>)['x-maharness-card-token'], 'tok2');

  await client.respondCard('card_3', { action: 'approve', reason: '看起来没问题' }, { idempotencyKey: 'k3' });
  assert.deepEqual(JSON.parse(String(calls[3].init.body)), {
    idempotencyKey: 'k3',
    approved: true,
    reason: '看起来没问题',
  });
  assert.equal((calls[3].init.headers as Record<string, string>)['x-maharness-card-token'], undefined);

  await client.respondCard('card_4', { action: 'reject', reason: '先不改' }, { idempotencyKey: 'k4' });
  assert.deepEqual(JSON.parse(String(calls[4].init.body)), { idempotencyKey: 'k4', approved: false, reason: '先不改' });

  await client.respondCard('card_5', { action: 'cancel' }, { idempotencyKey: 'k5' });
  assert.deepEqual(JSON.parse(String(calls[5].init.body)), { idempotencyKey: 'k5', action: 'cancel' });

  await client.requestSecret({ title: 'GitHub 令牌', secretRef: 'github.token', sessionId: 's1' });
  assert.equal(calls[6].url, 'http://127.0.0.1:9/api/cards/secret-request');
  assert.deepEqual(JSON.parse(String(calls[6].init.body)), {
    title: 'GitHub 令牌',
    secretRef: 'github.token',
    sessionId: 's1',
  });
});

test('runHeadless 遇到 card_required：onCard 回传后继续消费并完成', async () => {
  const { client, calls } = fakeHeadlessClient({
    events: [
      {
        seq: 1,
        type: 'card_required',
        data: {
          active: true,
          cardId: 'card_a',
          kind: 'question',
          title: '选一个',
          payload: { options: [{ id: 'opt_1', label: 'A' }] },
          cardToken: 'tok-a',
        },
      },
      { seq: 2, type: 'answer', data: { text: '完成了' } },
    ],
    run: { id: 'r1', status: 'completed', answer: '完成了' },
  });
  const seen: string[] = [];
  const result = await runHeadless(client as unknown as HeadlessClient, {
    prompt: 'do',
    model: 'm',
    provider: 'p',
    onCard: (card) => {
      seen.push(`${card.id}:${card.kind}:${card.cardToken ?? ''}`);
      return { action: 'answer', optionId: 'opt_1' };
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.answer, '完成了');
  assert.equal(result.eventCount, 2);
  assert.deepEqual(result.pendingCards, []);
  assert.deepEqual(seen, ['card_a:question:tok-a']);
  assert.ok(
    calls.includes('respondCard:card_a:{"action":"answer","optionId":"opt_1"}:tok-a:headless:r1:card_a'),
    `应使用 run+卡片稳定的幂等键回传，实际调用：${calls.join(' | ')}`,
  );
});

test('runHeadless 遇到 card_required 且无 onCard/回调返回 wait：停在 waiting_card 并保留待处理卡片', async () => {
  const noCallback = fakeHeadlessClient({
    events: [
      {
        seq: 1,
        type: 'card_required',
        data: { active: true, cardId: 'card_b', kind: 'secret', title: '令牌', payload: { secretRef: 'github.token' }, cardToken: 'tok-b' },
      },
      { seq: 2, type: 'answer', data: { text: '不应消费' } },
    ],
    run: { id: 'r1', status: 'waiting_card' },
  });
  const result = await runHeadless(noCallback.client as unknown as HeadlessClient, { prompt: 'do', model: 'm', provider: 'p' });
  assert.equal(result.status, 'waiting_card');
  assert.equal(result.eventCount, 1);
  assert.deepEqual(result.pendingCards, [
    {
      id: 'card_b',
      kind: 'secret',
      status: 'pending',
      title: '令牌',
      payload: { secretRef: 'github.token' },
      sessionId: 's1',
      runId: 'r1',
      cardToken: 'tok-b',
    },
  ]);
  assert.equal(
    noCallback.calls.some((call) => call.startsWith('respondCard')),
    false,
  );

  const waiting = fakeHeadlessClient({
    events: [{ seq: 1, type: 'card_required', data: { active: true, cardId: 'card_c', kind: 'question', title: '问题', payload: {} } }],
    run: { id: 'r1', status: 'waiting_card' },
  });
  const waited = await runHeadless(waiting.client as unknown as HeadlessClient, {
    prompt: 'do',
    model: 'm',
    provider: 'p',
    onCard: () => 'wait',
  });
  assert.equal(waited.status, 'waiting_card');
  assert.equal(waited.pendingCards.length, 1);
  assert.equal(
    waiting.calls.some((call) => call.startsWith('respondCard')),
    false,
  );

  const inactive = fakeHeadlessClient({
    events: [
      { seq: 1, type: 'card_required', data: { active: false, cardId: 'card_old', kind: 'question', title: '已失效', payload: {} } },
      { seq: 2, type: 'answer', data: { text: '继续' } },
    ],
    run: { id: 'r1', status: 'completed', answer: '继续' },
  });
  const skipped = await runHeadless(inactive.client as unknown as HeadlessClient, { prompt: 'do', model: 'm', provider: 'p' });
  assert.equal(skipped.status, 'completed');
  assert.deepEqual(skipped.pendingCards, []);
});
