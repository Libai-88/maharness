import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ToolResult } from '../../../kernel/plugin-api';
import { ToolLoopBreaker } from '../repeat-breaker';

const ok = (data: unknown = 'same'): ToolResult => ({ ok: true, data });

describe('连续重复工具调用熔断', () => {
  test('同工具、同参数、同结果达到阈值后熔断', () => {
    const breaker = new ToolLoopBreaker(3);
    breaker.observe('read_file', { path: 'a.txt' }, ok());
    breaker.observe('read_file', { path: 'a.txt' }, ok());
    assert.equal(breaker.tripped, false);
    breaker.observe('read_file', { path: 'a.txt' }, ok());
    assert.equal(breaker.tripped, true);
    assert.equal(breaker.stopKind, 'tool-loop');
    assert.equal(breaker.stopCode, 'REPEATED_TOOL_CALL');
    assert.match(breaker.message, /连续 3 次调用 read_file/);
  });

  test('参数或结果变化会重置计数，正常轮询不触发', () => {
    const breaker = new ToolLoopBreaker(3);
    breaker.observe('read_file', { path: 'a.txt' }, ok('第一版'));
    breaker.observe('read_file', { path: 'a.txt' }, ok('第一版'));
    breaker.observe('read_file', { path: 'a.txt' }, ok('第二版'));
    breaker.observe('read_file', { path: 'a.txt' }, ok('第二版'));
    assert.equal(breaker.tripped, false);
    breaker.observe('read_file', { path: 'b.txt' }, ok('第二版'));
    assert.equal(breaker.tripped, false);
  });

  test('对象键顺序不同不影响同一性判断', () => {
    const breaker = new ToolLoopBreaker(2);
    breaker.observe('read_file', { path: 'a.txt', offset: 0 }, { ok: true, data: { a: 1, b: 2 } });
    breaker.observe('read_file', { offset: 0, path: 'a.txt' }, { ok: true, data: { b: 2, a: 1 } });
    assert.equal(breaker.tripped, true);
  });

  test('max=0 关闭熔断；未知副作用仍保留原有终止语义', () => {
    const off = new ToolLoopBreaker(0);
    for (let i = 0; i < 10; i++) off.observe('read_file', { path: 'a.txt' }, ok());
    assert.equal(off.tripped, false);
    assert.equal(off.shouldStop(ok()), false);

    const breaker = new ToolLoopBreaker(3);
    assert.equal(
      breaker.shouldStop({
        ok: false,
        error: '结果未知',
        failure: { code: 'EFFECT_OUTCOME_UNKNOWN', retryable: false, outcome: 'unknown' },
      }),
      true,
    );
    assert.equal(breaker.stopKind, 'policy');
    assert.equal(breaker.stopCode, undefined);
  });
});
