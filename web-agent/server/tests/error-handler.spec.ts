import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { requestErrorHandler } from '../http/error-handler';

function fakeRes(headersSent: boolean) {
  const calls: string[] = [];
  const res = {
    headersSent,
    status(code: number) {
      calls.push(`status:${code}`);
      return res;
    },
    json(body: unknown) {
      calls.push(`json:${JSON.stringify(body)}`);
      return res;
    },
  };
  return { res: res as unknown as Response, calls };
}

test('响应头未发送时兜底返回 500 JSON', () => {
  const { res, calls } = fakeRes(false);
  let nextCalled = false;
  requestErrorHandler(new Error('boom'), {} as Request, res, (() => {
    nextCalled = true;
  }) as NextFunction);
  assert.equal(nextCalled, false);
  assert.deepEqual(calls, ['status:500', 'json:{"error":"服务器内部错误"}']);
});

test('响应头已发送时交回 Express 销毁连接，不再二次写响应', () => {
  const { res, calls } = fakeRes(true);
  const error = new Error('stream failed');
  let received: unknown;
  requestErrorHandler(error, {} as Request, res, ((err?: unknown) => {
    received = err;
  }) as NextFunction);
  assert.equal(received, error);
  assert.deepEqual(calls, []);
});
