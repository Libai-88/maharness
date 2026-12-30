import assert from 'node:assert/strict';
import test from 'node:test';
import { countInfraAbErrors, evaluateScaffoldAblation, isInfraAbError } from '../ablation';
import type { AbArmSample } from '../metrics';

function mkSample(over: Partial<AbArmSample>): AbArmSample {
  return {
    arm: 'mainloop-enhanced',
    task: 't1',
    model: 'm',
    provider: 'openai',
    passed: true,
    status: 'completed',
    modelCalls: 4,
    turns: 4,
    tokens: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 200 },
    costUsd: 0,
    elapsedMs: 1000,
    checks: [{ name: '产物正确', passed: true }],
    toolCalls: [],
    approvals: 0,
    answer: '',
    ...over,
  } as AbArmSample;
}

test('infraBlocked 护栏：上游 401 鉴权失败导致两组通过率相同时绝不判 removeCandidate', () => {
  // 复现 Wave 6.5 实测事故：three-way 基线 mainloop-enhanced 全 401（0%），ablate 组也全 401（0%）
  const authErr = 'LLM 请求失败 [openai] 401: {"error":{"message":"WorkBuddy refused sign-in: invalid_grant: refresh token revoked"}}';
  const base = Array.from({ length: 60 }, (_, i) =>
    mkSample({
      task: `task-${i}`,
      passed: false,
      status: 'error',
      modelCalls: 1,
      tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      error: authErr,
    }),
  );
  const ab = base.map((s) => ({ ...s }));
  const v = evaluateScaffoldAblation({
    arm: 'mainloop-enhanced',
    flag: 'stripToolDescriptions',
    baselineSamples: base,
    ablatedSamples: ab,
  });
  assert.equal(v.matrixComplete, true, '形式上矩阵行数齐全');
  assert.equal(v.passRateDelta, 0, '错误地看起来通过率未下降');
  assert.equal(v.infraBlocked, true);
  assert.equal(v.infraErrorCount, 120);
  assert.equal(v.removeCandidate, false, '严禁把网关 401 故障当成脚手架可删证据');
  assert.ok(v.reason.includes('基础设施') || v.reason.includes('infra_blocked'));
});

test('infraBlocked 护栏：正常业务失败不误判为基础设施错误，干净矩阵保持原判定逻辑', () => {
  const businessFail = mkSample({ passed: false, status: 'completed', modelCalls: 5 });
  assert.equal(isInfraAbError(businessFail), false);
  const timeoutFail = mkSample({ passed: false, status: 'call_limit', modelCalls: 14, error: 'CASE_TIMEOUT' });
  assert.equal(isInfraAbError(timeoutFail), false);
  assert.equal(countInfraAbErrors([businessFail, timeoutFail]), 0);

  const base = Array.from({ length: 10 }, (_, i) => mkSample({ task: `t-${i}`, passed: true }));
  const abSame = base.map((s) => ({ ...s }));
  const clean = evaluateScaffoldAblation({
    arm: 'mainloop-enhanced',
    flag: 'disableExtraGuidance',
    baselineSamples: base,
    ablatedSamples: abSame,
  });
  assert.equal(clean.infraBlocked, false);
  assert.equal(clean.removeCandidate, true, '干净且无回归矩阵仍按宪章判 removeCandidate=true');
});

test('infraBlocked 护栏：仅消融组出现零星网络错误也触发保护，防止局部样本丢失污染通过率', () => {
  const base = Array.from({ length: 10 }, (_, i) => mkSample({ task: `t-${i}`, passed: i < 5 }));
  const ab = base.map((s) => ({ ...s }));
  ab[0] = { ...ab[0]!, passed: false, status: 'error', error: 'LLM 请求失败 [openai] fetch failed ECONNREFUSED' };
  const v = evaluateScaffoldAblation({
    arm: 'mainloop-enhanced',
    flag: 'disableContextPreamble',
    baselineSamples: base,
    ablatedSamples: ab,
  });
  assert.equal(v.infraBlocked, true);
  assert.equal(v.removeCandidate, false);
});
