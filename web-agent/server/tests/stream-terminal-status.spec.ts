import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import type { RunEvent, RunRecord } from '../../kernel/run';
import type { RunService } from '../run-service';
import type { RouteDeps } from '../routes/shared';
import { streamRunEvents } from '../routes/run-events';

class OpenResponse extends EventEmitter {
  writableEnded = false;
  destroyed = false;
  writableNeedDrain = false;
  ended = 0;
  readonly frames: string[] = [];
  writeHead(): this {
    return this;
  }
  write(chunk: string): boolean {
    this.frames.push(chunk);
    return true;
  }
  end(): this {
    this.ended += 1;
    this.writableEnded = true;
    this.emit('close');
    return this;
  }
}

test('SSE 终态判定走 status 点查，不在每次 drain 调 service.get 解析整条 RunRecord', () => {
  const base = { runId: 'r1', createdAt: 1 };
  const events: RunEvent[] = [{ ...base, seq: 1, type: 'state', data: { status: 'completed' } }];
  const run = { id: 'r1', sessionId: 's1', tenantId: 'default', status: 'completed' } as RunRecord;
  let statusCalls = 0;
  let getCalls = 0;
  const deps = {
    store: {
      runs: {
        events: (_id: string, after: number) => events.filter((event) => event.seq > after),
        status: () => {
          statusCalls += 1;
          return 'completed';
        },
      },
    },
  } as unknown as RouteDeps;
  const service = {
    subscribe: () => () => undefined,
    get: () => {
      getCalls += 1;
      return { status: 'completed' };
    },
  } as unknown as RunService;
  const req = { get: () => undefined, query: {} } as unknown as Request;
  const res = new OpenResponse();

  streamRunEvents(req, res as unknown as Response, run, deps, service);
  assert.equal(res.ended, 1);
  assert.ok(statusCalls >= 1);
  assert.equal(getCalls, 0);
});

test('drain 中读库抛错时不泄漏心跳与订阅，主动收尾让客户端按游标重连', () => {
  const run = { id: 'r1', sessionId: 's1', tenantId: 'default', status: 'running' } as RunRecord;
  let unsubscribed = false;
  let ended = 0;
  const deps = {
    store: {
      runs: {
        events: () => {
          throw new Error('sqlite busy');
        },
      },
    },
  } as unknown as RouteDeps;
  const service = {
    subscribe: () => () => {
      unsubscribed = true;
    },
    get: () => ({ status: 'running' }),
  } as unknown as RunService;
  const req = { get: () => undefined, query: {} } as unknown as Request;
  const res = new OpenResponse();
  const origEnd = res.end.bind(res);
  res.end = () => {
    ended += 1;
    return origEnd();
  };

  streamRunEvents(req, res as unknown as Response, run, deps, service);
  assert.equal(ended, 1);
  assert.equal(unsubscribed, true);
});
