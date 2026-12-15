import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatHandlers } from '../api';
import { activeRun, streamChat, subscribeRun, type RunInfo } from '../run-api';

const run = (patch: Partial<RunInfo> = {}): RunInfo =>
  ({
    id: 'r1',
    sessionId: 's1',
    objective: '测试任务',
    providerId: 'p',
    model: 'm',
    status: 'completed',
    cost: 0,
    tokensIn: 3,
    tokensOut: 4,
    createdAt: 1,
    updatedAt: 2,
    answer: '结果',
    ...patch,
  }) as unknown as RunInfo;

function sse(body: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const frame = (id: number, event: string, data: unknown) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function stubCreate(bodies: Record<string, unknown>[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/runs') && init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ runId: 'r1', run: run({ status: 'running' }) }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(url).endsWith('/api/v2/runs/r1')) {
        return new Response(JSON.stringify(run({ status: 'completed' })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return sse(frame(1, 'done', { content: 'ok', usage: { input: 1, output: 1 }, cost: 0 }));
    }),
  );
}

describe('streamChat harness profile', () => {
  it('默认以 guided 创建新任务', async () => {
    const bodies: Record<string, unknown>[] = [];
    stubCreate(bodies);
    await streamChat('s1', { message: '默认任务' }, {} as ChatHandlers);
    expect(bodies[0].harnessProfile).toBe('guided');
  });

  it('设置 freehand 后由新任务透传，不需要调用方逐处传参', async () => {
    localStorage.setItem('maharness-harness-profile', 'freehand');
    const bodies: Record<string, unknown>[] = [];
    stubCreate(bodies);
    await streamChat('s1', { message: '自由任务' }, {} as ChatHandlers);
    expect(bodies[0].harnessProfile).toBe('freehand');
  });

  it('返工任务沿用原任务档位，不被当前设置覆盖', async () => {
    localStorage.setItem('maharness-harness-profile', 'freehand');
    const bodies: Record<string, unknown>[] = [];
    stubCreate(bodies);
    await streamChat('s1', { message: '返工', reworkOfRunId: 'old-run' }, {} as ChatHandlers);
    expect(bodies[0].harnessProfile).toBeUndefined();
  });

  it('显式 requestKey 原样作为 Idempotency-Key，供失败重试复用', async () => {
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('/runs') && init?.method === 'POST') {
          keys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
          return new Response(JSON.stringify({ runId: 'r1', run: run({ status: 'running' }) }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (String(url).endsWith('/api/v2/runs/r1')) return new Response(JSON.stringify(run()), { status: 200 });
        return sse(frame(1, 'done', { content: 'ok', usage: { input: 1, output: 1 }, cost: 0 }));
      }),
    );
    await streamChat('s1', { message: '重试同一条', requestKey: 'retry-key-1' }, {} as ChatHandlers);
    expect(keys).toEqual(['retry-key-1']);
  });

  it('未提供 requestKey 时仍生成新的幂等键', async () => {
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('/runs') && init?.method === 'POST') {
          keys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
          return new Response(JSON.stringify({ runId: 'r1', run: run({ status: 'running' }) }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (String(url).endsWith('/api/v2/runs/r1')) return new Response(JSON.stringify(run()), { status: 200 });
        return sse(frame(1, 'done', { content: 'ok', usage: { input: 1, output: 1 }, cost: 0 }));
      }),
    );
    await streamChat('s1', { message: '新消息' }, {} as ChatHandlers);
    await streamChat('s1', { message: '另一条' }, {} as ChatHandlers);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys.every((key) => key.length > 0)).toBe(true);
  });
});

describe('activeRun', () => {
  it('只把未终结状态视为活跃', () => {
    expect(activeRun(run({ status: 'running' }))).toBe(true);
    expect(activeRun(run({ status: 'waiting_approval' }))).toBe(true);
    expect(activeRun(run({ status: 'completed' }))).toBe(false);
    expect(activeRun(run({ status: 'cancelled' }))).toBe(false);
  });
});

describe('subscribeRun', () => {
  it('按 SSE 序号推进游标、忽略重放帧，并在任务终结时回调 onDone/onEnd', async () => {
    const requests: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        requests.push({ url, headers });
        if (url.includes('/events')) {
          return sse(
            frame(1, 'start', { traceId: 't1' }) +
              frame(2, 'delta', { text: '你' }) +
              frame(3, 'done', { content: '你好', usage: { input: 1, output: 2 }, cost: 0 }) +
              // 重放帧：序号不大于游标，应被丢弃
              frame(2, 'delta', { text: '不该出现' }),
          );
        }
        return new Response(JSON.stringify(run({ status: 'completed' })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );

    const deltas: string[] = [];
    const done: unknown[] = [];
    const started: string[] = [];
    let ended = 0;
    await subscribeRun(
      'r1',
      {
        onStart: (traceId) => started.push(traceId),
        onDelta: (text) => deltas.push(text),
        onDone: (payload) => done.push(payload),
        onEnd: () => {
          ended++;
        },
      },
      undefined,
      0,
    );

    expect(started).toEqual(['t1']);
    expect(deltas).toEqual(['你']);
    expect(done).toHaveLength(1);
    expect(ended).toBe(1);
    // 断点续传：首个请求携带 Last-Event-ID，且事件 URL 带任务 id
    expect(requests[0].url).toContain('/api/v2/runs/r1/events');
    expect(requests[0].headers['Last-Event-ID']).toBe('0');
  });

  it('审批事件把 run 归属一并交给回调，不让会话首帧丢委派来源', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events'))
          return sse(
            frame(1, 'start', { traceId: 't-approval' }) +
              frame(2, 'approval_required', {
                approvalId: 'a1',
                name: 'write_file',
                summary: '写入 reports/a.md',
                approvalToken: 'tok',
                runId: 'child-run',
                parentRunId: 'parent-run',
                approvalSource: 'subagent',
                createdAt: 1234,
              }),
          );
        return new Response(JSON.stringify(run({ status: 'completed' })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );

    const seen: unknown[][] = [];
    await subscribeRun('r1', {
      onApprovalRequired: (...args) => seen.push(args),
    });

    expect(seen).toEqual([
      [
        'a1',
        'write_file',
        '写入 reports/a.md',
        'tok',
        { runId: 'child-run', parentRunId: 'parent-run', approvalSource: 'subagent', createdAt: 1234 },
      ],
    ]);
  });

  it('任务被取消时回调 onError 并标记为 aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events')) return sse('');
        return new Response(JSON.stringify(run({ status: 'cancelled', answer: undefined })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const errors: [string, string | undefined][] = [];
    await subscribeRun('r2', { onError: (message, kind) => errors.push([message, kind]) });

    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toBe('aborted');
  });
});
