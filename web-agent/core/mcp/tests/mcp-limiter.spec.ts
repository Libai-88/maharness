import assert from 'node:assert/strict';
import test from 'node:test';
import { McpCallLimiter } from '../limits';

test('同步 acquire 保持原语义：超并发立即拒绝不排队', () => {
  const limiter = new McpCallLimiter(10, 2);
  assert.equal(limiter.acquire(), undefined);
  assert.equal(limiter.acquire(), undefined);
  assert.match(limiter.acquire() ?? '', /并发调用超出配额/);
  limiter.release();
  limiter.release();
  assert.equal(limiter.activeCalls, 0);
});

test('acquireAsync 在并发满时 FIFO 排队等待 release 后依次放行', async () => {
  const limiter = new McpCallLimiter(0, 2);
  assert.equal(await limiter.acquireAsync(), true);
  assert.equal(await limiter.acquireAsync(), true);
  const order: number[] = [];
  const p1 = limiter.acquireAsync().then((ok) => {
    order.push(1);
    return ok;
  });
  const p2 = limiter.acquireAsync().then((ok) => {
    order.push(2);
    return ok;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, []);
  assert.equal(limiter.stats().queued, 2);
  limiter.release();
  assert.equal(await p1, true);
  limiter.release();
  assert.equal(await p2, true);
  assert.deepEqual(order, [1, 2]);
  assert.ok(limiter.stats().peakActive <= 2);
  limiter.release();
  limiter.release();
});

test('acquireAsync 支持 AbortSignal 取消与超时拒绝，取消不消耗配额', async () => {
  const limiter = new McpCallLimiter(0, 1);
  assert.equal(await limiter.acquireAsync(), true);
  const ctrl = new AbortController();
  const cancelled = limiter.acquireAsync(ctrl.signal);
  setTimeout(() => ctrl.abort(), 15);
  assert.equal(await cancelled, false);
  assert.equal(limiter.stats().queued, 0);

  assert.equal(await limiter.acquireAsync(undefined, 30), false, '超时未等到空位应返回 false');
  limiter.release();
  assert.equal(await limiter.acquireAsync(), true, '取消与超时的等待者不得泄漏配额');
  limiter.release();
});

test('acquireAsync 每分钟窗口配额满时等待窗口滑动而非立即拒绝', async () => {
  const limiter = new McpCallLimiter(2, 0);
  assert.equal(await limiter.acquireAsync(), true);
  assert.equal(await limiter.acquireAsync(), true);
  const calls = (limiter as unknown as { calls: number[] }).calls;
  calls[0] = Date.now() - 59_950; // 将最早一次调用挪到接近 60s 边界，使窗口在 ~50ms 后释放
  const queuedPromise = limiter.acquireAsync(undefined, 2000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(limiter.stats().queued, 1, '窗口满时应处于排队状态');
  assert.equal(await queuedPromise, true, '窗口滑动后排队请求自动放行');
});
