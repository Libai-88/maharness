import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import type { Express, Request, Response } from 'express';
interface BusEvent {
  type: string;
  ts: number;
  data?: unknown;
  traceId?: string;
}
import { Store } from '../db';
import { registerEventRoutes } from '../routes/events';
import { SseConnectionLimiter } from '../routes/shared';
import type { RouteDeps } from '../routes/shared';

class FakeResponse extends EventEmitter {
  frames: string[] = [];
  headers: Record<string, string | number> = {};
  statusCode = 200;
  destroyed = false;
  writableLength = 0;

  setHeader(name: string, value: string | number): void {
    this.headers[name] = value;
  }

  writeHead(status: number, headers?: Record<string, string>): void {
    this.statusCode = status;
    if (headers) this.headers = { ...this.headers, ...headers };
  }

  write(chunk: string): boolean {
    this.frames.push(String(chunk));
    return true;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(body: unknown): void {
    this.frames.push(JSON.stringify(body));
  }

  end(): void {}

  destroy(): void {
    this.destroyed = true;
  }

  eventCount(): number {
    return this.frames.filter((frame) => frame.startsWith('event: event\n')).length;
  }
}

class CorkableResponse extends FakeResponse {
  corkCalls = 0;
  uncorkCalls = 0;
  corked = false;
  private readonly buffer: string[] = [];

  cork(): void {
    this.corkCalls += 1;
    this.corked = true;
  }

  uncork(): void {
    this.uncorkCalls += 1;
    this.corked = false;
    if (this.buffer.length > 0) this.frames.push(this.buffer.join(''));
    this.buffer.length = 0;
  }

  override write(chunk: string): boolean {
    if (this.corked) {
      this.buffer.push(String(chunk));
      return true;
    }
    this.frames.push(String(chunk));
    return true;
  }
}

function makeBus() {
  const wildcard = new Set<(event: BusEvent) => void>();
  const listeners = new Map<string, Set<(event: BusEvent) => void>>();
  return {
    wildcardCount: () => wildcard.size,
    emit: (event: BusEvent) => {
      for (const fn of [...wildcard]) fn(event);
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
    },
    on: (pattern: string, fn: (event: BusEvent) => void) => {
      const target = pattern === '*' ? wildcard : (listeners.get(pattern) ?? new Set());
      target.add(fn);
      if (pattern !== '*') listeners.set(pattern, target);
      return () => target.delete(fn);
    },
  };
}

describe('/api/events 单监听器多路扇出', () => {
  test('多个客户端共享 1 个总线通配监听、会话租户查询有缓存，最后连接断开摘除监听', (t) => {
    const bus = makeBus();
    const store = new Store(':memory:');
    let getSessionCalls = 0;
    store.getSession = ((id: string) => {
      getSessionCalls += 1;
      return id === 's-known' ? ({ id, tenantId: 'default' } as never) : undefined;
    }) as typeof store.getSession;

    let handler: ((req: Request, res: Response) => void) | undefined;
    const app = {
      get: (_path: string, routeHandler: (req: Request, res: Response) => void) => {
        handler = routeHandler;
      },
    } as unknown as Express;
    const deps = {
      kernel: { bus, config: { get: (_key: string, fallback?: unknown) => fallback } },
      store,
      sseLimiter: new SseConnectionLimiter(8),
      tracker: { onConnect: () => {}, onDisconnect: () => {} },
    } as unknown as RouteDeps;

    try {
      registerEventRoutes(app, deps);
      assert.ok(handler, '已注册 /api/events');
      const clients: FakeResponse[] = [];
      t.after(() => {
        for (const res of clients) res.emit('close');
      });
      for (let i = 0; i < 6; i++) {
        const res = new FakeResponse();
        clients.push(res);
        handler({ tenantId: i === 5 ? 'other' : 'default' } as unknown as Request, res as unknown as Response);
      }
      assert.equal(bus.wildcardCount(), 1, '6 个 SSE 连接只应挂 1 个总线通配监听器');

      for (let n = 0; n < 200; n++) {
        bus.emit({ type: 'trace.step', ts: n, data: { sessionId: 's-known', seq: n } });
      }
      for (let i = 0; i < 5; i++) assert.equal(clients[i].eventCount(), 200);
      assert.equal(clients[5].eventCount(), 0, 'other 租户不得收到 default 会话事件');
      assert.ok(getSessionCalls <= 2, `200 事件 × 5 客户端不应反复查库，实际 getSession 调用 ${getSessionCalls} 次`);

      for (let i = 0; i < 5; i++) clients[i].emit('close');
      assert.equal(bus.wildcardCount(), 1, '仍有连接存活时保留共享监听');
      clients[5].emit('close');
      assert.equal(bus.wildcardCount(), 0, '最后一个客户端断开后摘除总线监听');
      bus.emit({ type: 'trace.step', ts: 999, data: { sessionId: 's-known' } });
      assert.equal(clients[0].eventCount(), 200, '断开后不再写帧');
    } finally {
      store.close();
    }
  });

  test('同 tick 的批量 SSE 事件通过 cork 合帧为一次底层写出，下一 tick 自动 uncork 且顺序不变', async (t) => {
    const bus = makeBus();
    const store = new Store(':memory:');
    let handler: ((req: Request, res: Response) => void) | undefined;
    const app = {
      get: (_path: string, routeHandler: (req: Request, res: Response) => void) => {
        handler = routeHandler;
      },
    } as unknown as Express;
    const deps = {
      kernel: { bus, config: { get: (_key: string, fallback?: unknown) => fallback } },
      store,
      sseLimiter: new SseConnectionLimiter(8),
      tracker: { onConnect: () => {}, onDisconnect: () => {} },
    } as unknown as RouteDeps;
    try {
      registerEventRoutes(app, deps);
      assert.ok(handler);
      const res = new CorkableResponse();
      t.after(() => res.emit('close'));
      handler({ tenantId: 'default' } as unknown as Request, res as unknown as Response);
      const initialFrames = res.frames.length;
      for (let n = 0; n < 100; n++) {
        bus.emit({ type: 'trace.step', ts: n, data: { sessionId: 's-missing', seq: n, tenantId: 'default' } });
      }
      assert.equal(res.corkCalls, 1, '同 tick 多次写帧只应 cork 一次');
      assert.equal(res.frames.length, initialFrames, 'cork 期间帧先缓冲，尚未逐帧写出');
      assert.equal(res.uncorkCalls, 0, 'nextTick 之前不 uncork');

      await new Promise<void>((resolve) => process.nextTick(resolve));
      assert.equal(res.uncorkCalls, 1);
      assert.equal(res.frames.length, initialFrames + 1, '100 帧应合并为一次底层写出');
      const merged = res.frames[res.frames.length - 1] ?? '';
      assert.equal(merged.split('event: event\n').length - 1, 100);
      const seqs = [...merged.matchAll(/"seq":(\d+)/g)].map((m) => Number(m[1]));
      assert.deepEqual(
        seqs,
        Array.from({ length: 100 }, (_, i) => i),
        '合帧不得改变事件顺序',
      );
    } finally {
      store.close();
    }
  });
});
