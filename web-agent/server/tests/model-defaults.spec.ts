import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  configuredContextPreset,
  configuredReasoningChoice,
  isContextPreset,
  isReasoningChoice,
  resolveEffectiveContextWindow,
  resolveReasoningEffort,
  contextChoicesForWindow,
} from '../usecases/model-defaults';
import { parseRunPreferences } from '../routes/run-preferences';

function configOf(values: Record<string, unknown>, legacyContext?: Record<string, unknown>) {
  return {
    get<T>(key: string, fallback?: T): T {
      return (key in values ? values[key] : fallback) as T;
    },
    snapshot: () => ({ ...(legacyContext ? { context: legacyContext } : {}) }),
  };
}

test('configuredContextPreset：缺省 auto，旧版只写 maxTokens 视为 custom，显式 preset 优先', () => {
  assert.equal(configuredContextPreset(configOf({}, undefined)), 'auto');
  assert.equal(configuredContextPreset(configOf({}, { maxTokens: 50_000 })), 'custom');
  assert.equal(configuredContextPreset(configOf({ 'context.preset': 'long' }, { maxTokens: 50_000 })), 'long');
  assert.equal(configuredContextPreset(configOf({ 'context.preset': 'bogus' }, undefined)), 'auto');
});

test('configuredReasoningChoice：合法枚举透传，非法或缺省回到 auto', () => {
  assert.equal(configuredReasoningChoice(configOf({})), 'auto');
  assert.equal(configuredReasoningChoice(configOf({ 'agent.reasoningEffort': 'high' })), 'high');
  assert.equal(configuredReasoningChoice(configOf({ 'agent.reasoningEffort': 'max' })), 'auto');
});

test('resolveEffectiveContextWindow：auto/long/max/custom 均不越过模型窗口', () => {
  assert.equal(resolveEffectiveContextWindow({ modelWindow: 200_000, configuredMax: 60_000, configuredPreset: 'auto' }), 200_000);
  assert.equal(resolveEffectiveContextWindow({ configuredMax: 60_000, configuredPreset: 'auto' }), 60_000);
  assert.equal(resolveEffectiveContextWindow({ modelWindow: 200_000, configuredMax: 60_000, configuredPreset: 'standard' }), 32_000);
  assert.equal(resolveEffectiveContextWindow({ modelWindow: 100_000, configuredMax: 60_000, configuredPreset: 'long' }), 100_000);
  assert.equal(resolveEffectiveContextWindow({ modelWindow: 64_000, configuredMax: 80_000, configuredPreset: 'custom' }), 64_000);
  assert.equal(resolveEffectiveContextWindow({ modelWindow: 200_000, configuredMax: 50_000, configuredPreset: 'custom' }), 50_000);
});

test('resolveEffectiveContextWindow：运行覆盖优先于配置 preset 与模型窗口', () => {
  assert.equal(
    resolveEffectiveContextWindow({ modelWindow: 200_000, configuredMax: 50_000, configuredPreset: 'long', override: 'standard' }),
    32_000,
  );
  assert.equal(
    resolveEffectiveContextWindow({ modelWindow: 64_000, configuredMax: 50_000, configuredPreset: 'standard', override: 48_000 }),
    48_000,
  );
  assert.equal(
    resolveEffectiveContextWindow({ modelWindow: 64_000, configuredMax: 50_000, configuredPreset: 'auto', override: 256_000 }),
    64_000,
  );
});

test('resolveReasoningEffort：auto 不发；能力明确不支持时不发；none 只在支持推理时发', () => {
  assert.equal(resolveReasoningEffort('auto', { reasoning: true }), undefined);
  assert.equal(resolveReasoningEffort('high', { reasoning: false }), undefined);
  assert.equal(resolveReasoningEffort('high', { reasoning: true }), 'high');
  assert.equal(resolveReasoningEffort('high'), 'high');
  assert.equal(resolveReasoningEffort('none', { reasoning: true }), 'none');
  assert.equal(resolveReasoningEffort('none', { reasoning: false }), undefined);
});

test('contextChoicesForWindow：按模型窗口生成不越界的档位，并保留 custom 校验', () => {
  assert.deepEqual(
    contextChoicesForWindow(16_000).map((item) => item.value),
    ['auto'],
  );
  assert.deepEqual(
    contextChoicesForWindow(32_000).map((item) => item.value),
    ['auto', 'standard'],
  );
  assert.deepEqual(
    contextChoicesForWindow(128_000).map((item) => item.value),
    ['auto', 'standard', 'long', 'max'],
  );
  assert.equal(isContextPreset('custom'), true);
  assert.equal(isContextPreset('huge'), false);
  assert.equal(isReasoningChoice('medium'), true);
  assert.equal(isReasoningChoice('extreme'), false);
});

test('parseRunPreferences：非法思考强度/上下文档位被拒绝，合法值透传', () => {
  assert.deepEqual(parseRunPreferences({}), {});
  assert.deepEqual(parseRunPreferences({ reasoningEffort: 'high', contextPreset: 'long' }), {
    reasoningEffort: 'high',
    contextPreset: 'long',
  });
  assert.throws(() => parseRunPreferences({ reasoningEffort: 'turbo' }), /思考强度/);
  assert.throws(() => parseRunPreferences({ contextPreset: 'custom' }), /上下文档位/);
  assert.throws(() => parseRunPreferences({ contextPreset: 'max', contextTokens: 1000 }), /上下文 token/);
  assert.deepEqual(parseRunPreferences({ contextPreset: 'custom', contextTokens: 24_000 }), {
    contextPreset: 'custom',
    contextTokens: 24_000,
  });
});
