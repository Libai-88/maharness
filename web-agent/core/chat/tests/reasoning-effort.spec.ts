import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LLMMessage } from '../../../kernel/plugin-api';
import { buildBody } from '../anthropic';
import { buildGeminiBody } from '../gemini';
import { extractFromProviderMeta } from '../../../kernel/modelCatalog';

const messages: LLMMessage[] = [{ role: 'user', content: '你好' }];

test('Anthropic：思考强度映射 budget_tokens，关闭时省略 thinking 并保留 temperature', () => {
  const low = buildBody('claude-sonnet', messages, { maxTokens: 4096, temperature: 0.3, reasoningEffort: 'low' });
  assert.deepEqual(low.thinking, { type: 'enabled', budget_tokens: 1024 });
  assert.equal('temperature' in low, false);
  const high = buildBody('claude-sonnet', messages, { maxTokens: 16384, reasoningEffort: 'high' });
  assert.deepEqual(high.thinking, { type: 'enabled', budget_tokens: 8192 });
  const none = buildBody('claude-sonnet', messages, { maxTokens: 4096, temperature: 0.3, reasoningEffort: 'none' });
  assert.equal('thinking' in none, false);
  assert.equal(none.temperature, 0.3);
  const tiny = buildBody('claude-sonnet', messages, { maxTokens: 1500, reasoningEffort: 'high' });
  assert.equal('thinking' in tiny, false);
  const tight = buildBody('claude-sonnet', messages, { maxTokens: 2500, reasoningEffort: 'high' });
  assert.deepEqual(tight.thinking, { type: 'enabled', budget_tokens: 1476 });
});

test('Gemini：2.5 走 thinkingBudget，Gemini 3 走 thinkingLevel，none 关闭预算', () => {
  const low = buildGeminiBody('gemini-2.5-flash', messages, { reasoningEffort: 'low' });
  assert.deepEqual(low.generationConfig.thinkingConfig, { thinkingBudget: 1024 });
  const high = buildGeminiBody('gemini-2.5-pro', messages, { reasoningEffort: 'high' });
  assert.deepEqual(high.generationConfig.thinkingConfig, { thinkingBudget: 16384 });
  const none = buildGeminiBody('gemini-2.5-flash', messages, { reasoningEffort: 'none' });
  assert.deepEqual(none.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  const g3 = buildGeminiBody('gemini-3-pro', messages, { reasoningEffort: 'medium' });
  assert.deepEqual(g3.generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
  const auto = buildGeminiBody('gemini-3-pro', messages, {});
  assert.equal('thinkingConfig' in auto.generationConfig, false);
});

test('extractFromProviderMeta：识别 Gemini/Anthropic/Ollama 上游能力字段', () => {
  assert.deepEqual(extractFromProviderMeta({ inputTokenLimit: 1_000_000, outputTokenLimit: 65_535 }), {
    contextWindow: 1_000_000,
    maxOutput: 65_535,
  });
  const anthropic = extractFromProviderMeta({ max_input_tokens: 200_000, capabilities: { image_input: true, thinking: true } });
  assert.equal(anthropic.contextWindow, 200_000);
  assert.equal(anthropic.vision, true);
  assert.equal(anthropic.reasoning, true);
  const ollama = extractFromProviderMeta({ model_info: { 'llama.context_length': 131_072 } });
  assert.equal(ollama.contextWindow, 131_072);
});
