import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TIMEOUT_SEC, HARD_TIMEOUT_SEC, MAX_TIMEOUT_SEC, normalizeTimeoutFor, normalizeTimeoutSec } from '../timeout';

describe('powershell timeout', () => {
  test('缺省/非法值回落到 120s', () => {
    assert.equal(normalizeTimeoutSec(undefined), DEFAULT_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(null), DEFAULT_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(''), DEFAULT_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec('abc'), DEFAULT_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(0), DEFAULT_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(-5), DEFAULT_TIMEOUT_SEC);
  });

  test('正常值四舍五入并夹在 [1, 3600]', () => {
    assert.equal(normalizeTimeoutSec(30), 30);
    assert.equal(normalizeTimeoutSec('90.4'), 90);
    assert.equal(normalizeTimeoutSec(0.4), 1);
    assert.equal(normalizeTimeoutSec(9999), MAX_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(86_400), MAX_TIMEOUT_SEC);
  });

  test('硬上限是单条命令 3600s，不承担任务 deadline', () => {
    assert.equal(MAX_TIMEOUT_SEC, 3600);
  });

  test('显式配置 powershell.maxTimeoutSec 才放开到 86400s', () => {
    assert.equal(HARD_TIMEOUT_SEC, 86_400);
    assert.equal(normalizeTimeoutFor(9999), MAX_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutFor(9999, 7200), 7200);
    assert.equal(normalizeTimeoutFor(99_999, 99_999), HARD_TIMEOUT_SEC);
    assert.equal(normalizeTimeoutSec(86_400, HARD_TIMEOUT_SEC), HARD_TIMEOUT_SEC);
  });
});
