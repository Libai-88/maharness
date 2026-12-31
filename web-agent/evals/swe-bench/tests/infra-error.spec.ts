import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSweInfraError } from '../infra-error';
import { classifyError } from '../../../kernel/error-policy';

test('isSweInfraError 覆盖 undici fetch failed / cause 断连码，不误伤普通工具超时与测试断言失败', () => {
  assert.equal(isSweInfraError('fetch failed'), true);
  assert.equal(isSweInfraError('request aborted: UND_ERR_SOCKET'), true);
  assert.equal(isSweInfraError('connect ECONNRESET 127.0.0.1'), true);
  assert.equal(isSweInfraError('LLM 请求失败 HTTP 401 unauthorized'), true);
  assert.equal(isSweInfraError('429 rate limit'), true);

  assert.equal(isSweInfraError('工具执行超时（30s）'), false);
  assert.equal(isSweInfraError('AssertionError: expected 1 to equal 2'), false);
  assert.equal(isSweInfraError('命令退出码 1：1 failed, 20 passed'), false);
});

test('classifyError 把 undici fetch failed（含 cause.code）识别为可重试 transient 网络错误', () => {
  const withCause = new TypeError('fetch failed', {
    cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
  });
  const c1 = classifyError(withCause);
  assert.equal(c1.category, 'transient');
  assert.equal(c1.retryable, true);
  assert.equal(c1.code, 'NETWORK_TRANSIENT');

  const plainFetch = classifyError(new TypeError('fetch failed'));
  assert.equal(plainFetch.category, 'transient');
  assert.equal(plainFetch.retryable, true);

  const http403 = classifyError(Object.assign(new Error('forbidden'), { status: 403 }));
  assert.equal(http403.category, 'auth');
  assert.equal(http403.retryable, false);
});
