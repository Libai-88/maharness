import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import type { RunEvent, RunRecord } from '../../kernel/run';
import type { RunService } from '../run-service';
import type { RouteDeps } from '../routes/shared';
import { streamRunEvents } from '../routes/run-events';

class FakeResponse extends EventEmitter {
  writableEnded = false;
  destroyed = false;
  writableNeedDrain = false;
  ended = 0;
  readonly frames: string[] = [];
  blockNextEvent = true;

  writeHead(): this {
    return this;
  }

  write(chunk: string): boolean {
    this.frames.push(chunk);
    // 初始 retry 帧允许直接写入；第一条业务事件模拟 socket 缓冲满，返回 false 并置背压。
    if (chunk.startsWith('retry:') || !this.blockNextEvent) return true;
    this.blockNextEvent = false;
    this.writableNeedDrain = true;
    return false;
  }

  end(): this {
    this.ended += 1;
    this.writableEnded = true;
    return this;
  }
}

test('SSE 事件流遇背压后从已写入事件的游标续发，不重复投递同一事件', () => {
  const base = { runId: 'r1', createdAt: 1 };
  const events: RunEvent[] = [
    { ...base, seq: 1, type: 'state', data: { status: 'running' } },
    { ...base, seq: 2, type: 'answer', data: { text: 'hello' } },
    { ...base, seq: 3, type: 'done', data: { content: 'hello' } },
  ];
  const run = { id: 'r1', sessionId: 's1', tenantId: 'default', status: 'completed' } as RunRecord;
  const deps = {
    store: {
      runs: {
        events: (_runId: string, after: number) => events.filter((event) => event.seq > after),
      },
    },
  } as unknown as RouteDeps;
  let subscribed: (() => void) | undefined;
  const service = {
    subscribe: (_runId: string, listener: () => void) => {
      subscribed = listener;
      return () => undefined;
    },
    get: () => ({ status: 'completed' }),
  } as unknown as RunService;
  const req = { get: () => undefined, query: {} } as unknown as Request;
  const res = new FakeResponse();

  streamRunEvents(req, res as unknown as Response, run, deps, service);
  assert.ok(subscribed);
  res.writableNeedDrain = false;
  res.emit('drain');

  const ids = res.frames.filter((frame) => frame.startsWith('id: ')).map((frame) => frame.split('\n')[0]);
  assert.deepEqual(ids, ['id: 1', 'id: 2', 'id: 3']);
  assert.equal(res.ended, 1);
  res.emit('close');
});

test('同一批多个审批事件只读取一次挂起审批列表', () => {
  const base = { runId: 'r1', createdAt: 1 };
  const events: RunEvent[] = [
    { ...base, seq: 1, type: 'approval_required', data: { approvalId: 'a1' } },
    { ...base, seq: 2, type: 'approval_required', data: { approvalId: 'a2' } },
  ];
  const run = { id: 'r1', sessionId: 's1', tenantId: 'default', status: 'running' } as RunRecord;
  let listCalls = 0;
  const deps = {
    store: {
      runs: {
        events: (_runId: string, after: number) => events.filter((event) => event.seq > after),
      },
    },
    kernel: {
      plugins: {
        resolveService: (name: string) =>
          name === 'service:chat'
            ? {
                listApprovals: () => {
                  listCalls += 1;
                  const at = Date.now() + 60_000;
                  return [
                    { id: 'a1', name: 'write_file', summary: 'a1', sessionId: 's1', createdAt: 1, expiresAt: at },
                    { id: 'a2', name: 'write_file', summary: 'a2', sessionId: 's1', createdAt: 1, expiresAt: at },
                  ];
                },
              }
            : undefined,
      },
    },
  } as unknown as RouteDeps;
  const service = {
    subscribe: () => () => undefined,
    get: () => ({ status: 'running' }),
  } as unknown as RunService;
  const req = { get: () => undefined, query: {} } as unknown as Request;
  const res = new FakeResponse();
  res.blockNextEvent = false;

  streamRunEvents(req, res as unknown as Response, run, deps, service);
  assert.equal(listCalls, 1);
  assert.ok(res.frames.some((frame) => frame.includes('"approvalToken"')));
  res.emit('close');
});
