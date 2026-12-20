import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runtimeClockContext } from '../runtime-context';

test('runtimeClockContext 以 user 尾部临时上下文表达，分钟粒度且不含秒/ISO', () => {
  const a = runtimeClockContext(Date.UTC(2026, 11, 20, 6, 35, 12), 'Asia/Shanghai');
  const b = runtimeClockContext(Date.UTC(2026, 11, 20, 6, 35, 58), 'Asia/Shanghai');
  assert.equal(a.role, 'user');
  assert.equal(a.context?.id, 'runtime-clock');
  assert.equal(a.context?.source, 'runtime-clock');
  assert.equal(a.context?.trust, 'core');
  assert.equal(a.context?.retention, 'ephemeral');
  assert.equal(a.context?.scope, 'runtime');
  assert.match(a.content ?? '', /当前时间（运行环境）：2026-12-20 14:35/);
  assert.doesNotMatch(a.content ?? '', /\d{2}:\d{2}:\d{2}|T\d{2}:\d{2}|UTC 时间：/);
  // 同一分钟内的不同秒发送内容逐字节一致
  assert.equal(a.content, b.content);
  // 跨分钟才变化
  const c = runtimeClockContext(Date.UTC(2026, 11, 20, 6, 36, 0), 'Asia/Shanghai');
  assert.notEqual(a.content, c.content);
});

test('runtimeClockContext 非法时区回退 UTC', () => {
  const message = runtimeClockContext(Date.UTC(2026, 11, 20, 6, 35, 0), 'Not/AZone');
  assert.equal(message.context?.retention, 'ephemeral');
  assert.match(message.content ?? '', /2026-12-20 06:35（.*UTC）/);
});
