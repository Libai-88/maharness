import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openAIRequestBody } from '../openai-body';
import type { LLMMessage, ModelCapability, ToolDef } from '../../../kernel/types';

const tool: ToolDef = {
  name: 'read_file',
  version: '1.0.0',
  permissions: ['workspace.read'],
  description: 'read a file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  outputSchema: { type: 'object' },
  sideEffect: 'read',
  handler: async () => ({ ok: true }),
};

const caps = (modelId: string, overrides: Partial<ModelCapability> = {}): ModelCapability => ({
  modelId,
  contextWindow: 128_000,
  maxOutput: 8_192,
  vision: false,
  tools: true,
  reasoning: false,
  priceIn: 0,
  priceOut: 0,
  enabled: true,
  source: 'manual',
  ...overrides,
});

const user = [{ role: 'user' as const, content: 'hi' }];

describe('OpenAI 兼容请求体按模型能力收敛', () => {
  it('回放时修复非法 JSON 并保留工具调用与失败结果的关联', () => {
    const calls = [
      { id: 'invalid', type: 'function' as const, function: { name: tool.name, arguments: '{broken' } },
      { id: 'valid', type: 'function' as const, function: { name: tool.name, arguments: '{"path":"notes.md"}' } },
    ];
    const failure: LLMMessage = { role: 'tool', tool_call_id: 'invalid', content: '{"ok":false,"kind":"invalid_arguments"}' };
    const success: LLMMessage = { role: 'tool', tool_call_id: 'valid', content: '{"ok":true}' };
    const body = openAIRequestBody(
      [...user, { role: 'assistant', content: '', tool_calls: calls }, failure, success],
      { model: 'spark-x2.6' },
      caps('spark-x2.6'),
    );
    assert.deepEqual(body.messages, [
      ...user,
      { role: 'assistant', content: '', tool_calls: [{ ...calls[0], function: { ...calls[0].function, arguments: '{}' } }, calls[1]] },
      failure,
      success,
    ]);
    assert.equal(calls[0].function.arguments, '{broken');
  });

  it('普通模型保留 temperature / max_tokens / tools', () => {
    const body = openAIRequestBody(user, { model: 'gpt-4o', maxTokens: 900, tools: [tool] }, caps('gpt-4o'));
    assert.equal(body.temperature, 0.7);
    assert.equal(body.max_tokens, 900);
    assert.equal('max_completion_tokens' in body, false);
    assert.equal(Array.isArray(body.tools), true);
  });

  it('推理模型省略 temperature，但仍用 max_tokens（DeepSeek 类）', () => {
    const body = openAIRequestBody(
      user,
      { model: 'deepseek-reasoner', maxTokens: 900, tools: [tool] },
      caps('deepseek-reasoner', { reasoning: true }),
    );
    assert.equal('temperature' in body, false);
    assert.equal(body.max_tokens, 900);
    assert.equal('max_completion_tokens' in body, false);
    assert.equal(Array.isArray(body.tools), true);
  });

  it('o1 / gpt-5 类改用 max_completion_tokens，并尊重 tools=false', () => {
    const body = openAIRequestBody(
      user,
      { model: 'o1-mini', maxTokens: 900, tools: [tool], reasoningEffort: 'low' },
      caps('o1-mini', { reasoning: true, tools: false }),
    );
    assert.equal('temperature' in body, false);
    assert.equal('max_tokens' in body, false);
    assert.equal(body.max_completion_tokens, 900);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal('tools' in body, false);
  });

  it('模型显式 tools=false 时不发工具 schema', () => {
    const body = openAIRequestBody(user, { model: 'text-only', tools: [tool] }, caps('text-only', { tools: false }));
    assert.equal('tools' in body, false);
  });
});
