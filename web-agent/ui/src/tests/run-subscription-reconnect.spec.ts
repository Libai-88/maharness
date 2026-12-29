import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatHandlers } from '../api';
import type { RunInfo } from '../run-api';
import { subscribeRunWithProjection } from '../run-subscription';

function run(patch: Partial<RunInfo> = {}): RunInfo {
  return {
    id: 'r1',
    sessionId: 's1',
    objective: '后台任务',
    providerId: 'p',
    model: 'm',
    status: 'running',
    cost: 0,
    tokensIn: 1,
    tokensOut: 2,
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  } as unknown as RunInfo;
}

function sseFrame(seq: number, event: string, data: Record<string, unknown>): string {
  return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sseResponse(body: string): Response {
  const encoded = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream', 'X-Maharness-Stream-Id': 'r1' } });
}

describe('断流自愈与后台任务保护', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('连续网络抖动 15 次不判死刑、不报 onError、保留恢复后续传游标直至收到后续正文', async () => {
    let call = 0;
    const lastEventIds: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      call++;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      lastEventIds.push(String(headers['Last-Event-ID'] ?? ''));
      if (call <= 15) throw new Error('模拟断网');
      if (call === 16) {
        return sseResponse(sseFrame(4, 'delta', { text: '断网期间的正文' }) + sseFrame(5, 'delta', { text: '与后续' }));
      }
      // 后续重连请求：证明游标已推进到 5，且返回 done 让订阅自然收尾
      return sseResponse(sseFrame(6, 'done', { content: '断网期间的正文与后续', usage: { input: 1, output: 2 }, cost: 0 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const deltas: string[] = [];
    const errors: unknown[] = [];
    const statuses: string[] = [];
    const donePayloads: unknown[] = [];
    const ac = new AbortController();
    const deps = {
      getRun: vi.fn(async () => run({ status: 'running' })),
      activeRun: (r: RunInfo) => r.status === 'running',
      runLabels: {} as never,
      dispatch: (event: string, data: Record<string, unknown>, h: Partial<ChatHandlers>) => {
        if (event === 'delta') h.onDelta?.(String(data.text ?? ''));
        if (event === 'done') {
          (h as { onDone?: (p: unknown) => void }).onDone?.(data);
          h.onEnd?.();
        }
      },
    };
    // settleFinishedRun 在收到 done 后调 getRun；最后一次 getRun 返回 completed 触发终态收尾
    deps.getRun = vi.fn(async () => {
      const terminal = lastEventIds.length >= 17;
      return run(terminal ? { status: 'completed', answer: '断网期间的正文与后续' } : { status: 'running' });
    });

    const finished = subscribeRunWithProjection(
      'r1',
      {
        onDelta: (t) => deltas.push(t),
        onError: (msg, kind) => errors.push({ msg, kind }),
        onStatus: (text) => statuses.push(text),
        onDone: (p) => donePayloads.push(p),
      },
      deps,
      ac.signal,
      3,
    );

    for (let i = 0; i < 40 && fetchMock.mock.calls.length < 17; i++) {
      await vi.advanceTimersByTimeAsync(5000);
    }
    await finished.catch(() => undefined);
    ac.abort();

    expect(errors).toEqual([]);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(17);
    expect(deltas.join('')).toBe('断网期间的正文与后续');
    expect(statuses.some((s) => s.includes('重连') || s.includes('连接'))).toBe(true);
    // 恢复后续传游标必须是 5（最后收到的 seq），不能跳回 3 或丢游标
    expect(lastEventIds.slice(16).some((v) => v === '5')).toBe(true);
  });

  it('浏览器触发 online 恢复网络事件时立即重连，无需干等退避计时器', async () => {
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call++;
      if (call === 1) throw new Error('offline');
      return sseResponse(sseFrame(1, 'delta', { text: 'ok' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const ac = new AbortController();
    const deltas: string[] = [];
    const promise = subscribeRunWithProjection(
      'r1',
      { onDelta: (t) => deltas.push(t) },
      {
        getRun: vi.fn(async () => run({ status: 'running' })),
        activeRun: (r: RunInfo) => r.status === 'running',
        runLabels: {} as never,
        dispatch: (event, data, h) => {
          if (event === 'delta') h.onDelta?.(String(data.text ?? ''));
        },
      },
      ac.signal,
      0,
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchMock.mock.calls.length).toBe(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(20);
    ac.abort();
    await promise.catch(() => undefined);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(deltas).toEqual(['ok']);
  });
});
