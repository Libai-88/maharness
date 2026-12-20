import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatHandlers } from '../api';
import type { RunInfo } from '../run-api';
import { subscribeRun } from '../run-api';
import { RunProjectionStore } from '../run-projection';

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

const frame = (id: number, event: string, data: unknown) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function sse(body: string, streamId?: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  const headers: Record<string, string> = { 'Content-Type': 'text/event-stream' };
  if (streamId) headers['X-Maharness-Stream-Id'] = streamId;
  return new Response(stream, { status: 200, headers });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('RunProjectionStore', () => {
  it('读栅栏按会话隔离：重开一个会话只淘汰它的旧 surface，旧清理不误伤新视图', () => {
    const store = new RunProjectionStore();
    const a1 = store.openSession('s1');
    const b1 = store.openSession('s2');
    const a2 = store.openSession('s1');
    expect(store.isCurrent(a1)).toBe(false);
    expect(store.isCurrent(a2)).toBe(true);
    expect(store.isCurrent(b1)).toBe(true);
    store.fence(a1);
    expect(store.isCurrent(a2)).toBe(true);
    store.fence(b1);
    expect(store.isCurrent(b1)).toBe(false);
  });

  it('运行时事件按 (streamId, cursor) 单调写入：乱序/重复丢弃，重连从已应用游标继续', () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    const lease = store.beginStream(surface, 'r1', 'stream-a');
    const applied: number[] = [];
    expect(lease.accept(3, () => applied.push(3))).toBe('applied');
    expect(lease.accept(2, () => applied.push(2))).toBe('stale_cursor');
    expect(lease.accept(3, () => applied.push(3))).toBe('stale_cursor');
    expect(lease.accept(5, () => applied.push(5))).toBe('applied');
    expect(lease.cursor).toBe(5);
    lease.close();
    const reconnected = store.beginStream(surface, 'r1', 'stream-a', 5);
    expect(reconnected.cursor).toBe(5);
    expect(reconnected.accept(5, () => applied.push(55))).toBe('stale_cursor');
    expect(reconnected.accept(6, () => applied.push(6))).toBe('applied');
    expect(applied).toEqual([3, 5, 6]);
  });

  it('同一 Run 只允许一个运行时写者：新租约让旧租约过期；换 streamId 也不倒退游标', () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    const oldLease = store.beginStream(surface, 'r1', 'stream-a');
    expect(oldLease.accept(1, () => undefined)).toBe('applied');
    const newLease = store.beginStream(surface, 'r1', 'stream-a');
    expect(oldLease.accept(2, () => undefined)).toBe('stale_stream');
    expect(newLease.accept(2, () => undefined)).toBe('applied');
    const switched = store.beginStream(surface, 'r1', 'stream-b');
    expect(newLease.accept(3, () => undefined)).toBe('stale_stream');
    expect(switched.accept(2, () => undefined)).toBe('stale_cursor');
    expect(switched.accept(3, () => undefined)).toBe('applied');
  });

  it('持久化交接只允许一次：运行流未关闭拒绝、交接后运行时写入被拒、持久写入按 turn 单调', () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    const lease = store.beginStream(surface, 'r1', 'stream-a');
    expect(lease.accept(1, () => undefined)).toBe('applied');
    let terminalCalls = 0;
    expect(store.handoff(surface, 'r1', 2, () => terminalCalls++)).toBe('runtime_active');
    lease.close();
    expect(store.handoff(surface, 'r1', 2, () => terminalCalls++)).toBe('applied');
    expect(store.handoff(surface, 'r1', 3, () => terminalCalls++)).toBe('already_handed_off');
    expect(terminalCalls).toBe(1);
    expect(lease.accept(2, () => undefined)).toBe('handoff');
    expect(store.applyPersisted(surface, 'r1', 2, () => undefined)).toBe('stale_cursor');
    expect(store.applyPersisted(surface, 'r1', 3, () => undefined)).toBe('applied');
  });
});

describe('subscribeRun 投影接线', () => {
  it('终态事件丢失时由宿主 getRun 接管一次，后续旧订阅不能再写', async () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events')) return sse(frame(1, 'state', { status: 'running' }), 'stream-a');
        return new Response(JSON.stringify(run({ status: 'completed', answer: '宿主兜底结果', eventCursor: 1 })), { status: 200 });
      }),
    );
    const done: unknown[] = [];
    let ended = 0;
    const handlers: Partial<ChatHandlers> = { onDone: (payload) => done.push(payload), onEnd: () => ended++ };
    await subscribeRun('r1', handlers, undefined, 0, { store, surface });
    expect(done).toHaveLength(1);
    expect((done[0] as { content: string }).content).toBe('宿主兜底结果');
    expect(ended).toBe(1);
    // 已交接为持久写者：再绑定一个 surface 也不会再次触发终态回调
    const next = store.openSession('s1');
    await subscribeRun('r1', handlers, undefined, 0, { store, surface: next });
    expect(done).toHaveLength(1);
    expect(ended).toBe(1);
  });

  it('流里已有 done 事件时交接不再重复 onDone', async () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events'))
          return sse(frame(1, 'done', { content: '流内结果', usage: { input: 1, output: 2 }, cost: 0 }), 'stream-a');
        return new Response(JSON.stringify(run({ status: 'completed', answer: '流内结果', eventCursor: 2 })), { status: 200 });
      }),
    );
    const done: unknown[] = [];
    let ended = 0;
    await subscribeRun('r1', { onDone: (payload) => done.push(payload), onEnd: () => ended++ }, undefined, 0, { store, surface });
    expect(done).toEqual([{ content: '流内结果', usage: { input: 1, output: 2 }, cost: 0 }]);
    expect(ended).toBe(1);
  });

  it('CRLF 在 chunk 边界被拆开时仍能识别帧边界并派发事件', async () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    const body = frame(1, 'delta', { text: '跨块' }).replace(/\n/g, '\r\n');
    const encoder = new TextEncoder();
    // 故意把 \r\n 的 \r 和 \n 分到两个 chunk，复现逐块 replace(/\r\n/g) 的边界丢失。
    const chunks = Array.from(body).map((char) => encoder.encode(char));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { 'X-Maharness-Stream-Id': 'stream-a' } });
        }
        return new Response(JSON.stringify(run({ status: 'completed', answer: '跨块', eventCursor: 1 })), { status: 200 });
      }),
    );
    const deltas: string[] = [];
    await subscribeRun('r1', { onDelta: (text) => deltas.push(text) }, undefined, 0, { store, surface });
    expect(deltas).toEqual(['跨块']);
  });

  it('已过期的 surface 不发起读取，也不再派发任何事件', async () => {
    const store = new RunProjectionStore();
    const stale = store.openSession('s1');
    store.openSession('s1');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await subscribeRun('r1', { onDelta: () => undefined }, undefined, 0, { store, surface: stale });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('断线后从已应用游标续传，重放帧不会重复写入', async () => {
    const store = new RunProjectionStore();
    const surface = store.openSession('s1');
    let attempts = 0;
    const lastEventIds: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/events')) {
          attempts += 1;
          lastEventIds.push(((init?.headers ?? {}) as Record<string, string>)['Last-Event-ID'] ?? '');
          if (attempts === 1) {
            const encoder = new TextEncoder();
            let sent = false;
            const broken = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!sent) {
                  sent = true;
                  controller.enqueue(encoder.encode(frame(1, 'delta', { text: '你' })));
                  return;
                }
                controller.error(new Error('连接断开'));
              },
            });
            return new Response(broken, { status: 200, headers: { 'X-Maharness-Stream-Id': 'stream-a' } });
          }
          return sse(
            frame(1, 'delta', { text: '不该重放' }) + frame(2, 'done', { content: '你好', usage: { input: 1, output: 1 }, cost: 0 }),
            'stream-a',
          );
        }
        return new Response(JSON.stringify(run({ status: 'completed', answer: '你好', eventCursor: 2 })), { status: 200 });
      }),
    );
    const deltas: string[] = [];
    await subscribeRun('r1', { onDelta: (text) => deltas.push(text) }, undefined, 0, { store, surface });
    expect(lastEventIds).toEqual(['0', '1']);
    expect(deltas).toEqual(['你']);
  });

  it('切换会话后旧订阅的迟到事件被读栅栏拦截并停止', async () => {
    const store = new RunProjectionStore();
    const oldSurface = store.openSession('s1');
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controllerRef = controller;
            },
          });
          return new Response(stream, { status: 200, headers: { 'X-Maharness-Stream-Id': 'stream-a' } });
        }
        return new Response(JSON.stringify(run({ status: 'running' })), { status: 200 });
      }),
    );
    const deltas: string[] = [];
    const subscription = subscribeRun('r1', { onDelta: (text) => deltas.push(text) }, undefined, 0, { store, surface: oldSurface });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controllerRef?.enqueue(new TextEncoder().encode(frame(1, 'delta', { text: '切换前' })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.openSession('s1');
    controllerRef?.enqueue(new TextEncoder().encode(frame(2, 'delta', { text: '切换后迟到' })));
    controllerRef?.close();
    await subscription;
    expect(deltas).toEqual(['切换前']);
  });
});
