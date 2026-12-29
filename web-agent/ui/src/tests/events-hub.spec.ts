import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeEvents } from '../api';

interface FakeMessage {
  data: string;
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Set<(event: FakeMessage) => void>>();
  closed = false;

  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: (event: FakeMessage) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, fn: (event: FakeMessage) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string, data = ''): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ data });
  }

  close(): void {
    this.closed = true;
  }
}

describe('subscribeEvents 共享事件总线连接', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('同一页面 7 个订阅者只建 1 条 EventSource 并本地扇出，退订干净', () => {
    const onlineSpy = vi.spyOn(window, 'addEventListener');
    const received = Array.from({ length: 7 }, () => vi.fn());
    const states = Array.from({ length: 7 }, () => vi.fn());
    const unsubs = received.map((fn, index) => subscribeEvents(fn, states[index]));

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(onlineSpy.mock.calls.filter(([type]) => type === 'online')).toHaveLength(1);

    const source = FakeEventSource.instances[0];
    source.emit('open');
    for (const state of states) expect(state).toHaveBeenCalledWith('open');

    source.emit('event', JSON.stringify({ type: 'provider.ok', data: { n: 1 }, ts: 1 }));
    for (const fn of received) expect(fn).toHaveBeenCalledTimes(1);

    for (const off of unsubs.slice(0, 6)) off();
    expect(source.closed).toBe(false);
    source.emit('event', JSON.stringify({ type: 'provider.ok', data: { n: 2 }, ts: 2 }));
    for (const fn of received.slice(0, 6)) expect(fn).toHaveBeenCalledTimes(1);
    expect(received[6]).toHaveBeenCalledTimes(2);

    unsubs[6]();
    expect(source.closed).toBe(true);
    onlineSpy.mockRestore();
  });

  it('单个订阅者回调抛错不影响其他订阅者，断线时 7 个订阅者只触发一次重连', () => {
    vi.useFakeTimers();
    const unsubs: Array<() => void> = [];
    const second = vi.fn();
    unsubs.push(
      subscribeEvents(() => {
        throw new Error('boom');
      }),
    );
    unsubs.push(subscribeEvents(second));
    for (let i = 0; i < 5; i++) unsubs.push(subscribeEvents(vi.fn()));

    const firstSource = FakeEventSource.instances[0];
    firstSource.emit('event', JSON.stringify({ type: 'provider.ok', data: { ok: true }, ts: 1 }));
    expect(second).toHaveBeenCalledTimes(1);

    firstSource.emit('error');
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1].closed).toBe(false);

    for (const off of unsubs) off();
  });
});
