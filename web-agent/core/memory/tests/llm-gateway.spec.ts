/** 记忆 LLM 网关适配：responseFormat/reasoningEffort 降级、跨 provider 故障转移、取消与 JSON 鲁棒解析。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LLMChunk, ProviderDef, ModelCapability } from '../../../kernel/types';
import type { ProviderGateway, ProviderGatewayHealth } from '../../../kernel/provider-gateway';
import { createGatewayMemoryLlm } from '../llm-gateway';
import { parseLlmMemoryItems } from '../llm-extract';

function providerOf(id: string, model: string, options: { reasoning?: boolean; structuredOutput?: boolean } = {}): ProviderDef {
  const capability = {
    modelId: model,
    reasoning: options.reasoning === true,
    contextWindow: 8192,
    maxOutput: 1024,
    vision: false,
    tools: true,
    priceIn: 0,
    priceOut: 0,
    enabled: true,
    source: 'manual',
  } as ModelCapability;
  return {
    id,
    label: id,
    defaultModel: model,
    models: [capability],
    capabilities: {
      streaming: true,
      toolCalls: false,
      structuredOutput: options.structuredOutput === true,
      vision: false,
      cancellation: true,
    },
    chat: async function* () {},
  } as unknown as ProviderDef;
}

interface CallRecord {
  providerId: string;
  options: Record<string, unknown>;
  purpose: string;
}

function gatewayOf(
  providers: ProviderDef[],
  behavior: (provider: ProviderDef, options: Record<string, unknown>) => Error | string,
  healthMap?: Map<string, ProviderGatewayHealth>,
) {
  const calls: CallRecord[] = [];
  const gateway = {
    call: (provider: ProviderDef, _messages: unknown, options: Record<string, unknown>, purpose: string) => {
      calls.push({ providerId: provider.id, options: { ...options }, purpose });
      const result = behavior(provider, options);
      return (async function* () {
        if (result instanceof Error) throw result;
        yield { type: 'delta', text: result } as LLMChunk;
      })();
    },
    providers: () => providers,
    getProvider: (id: string) => providers.find((item) => item.id === id),
    models: () => [],
    routeTask: () => undefined,
    routeCapability: () => undefined,
    health: (id: string) => healthMap?.get(id),
    embedding: () => undefined,
  } as unknown as ProviderGateway;
  return { gateway, calls };
}

const messages = [
  { role: 'system' as const, content: 'system' },
  { role: 'user' as const, content: 'user' },
];

test('结构化输出字段被拒：同 provider 去掉 responseFormat 重试并记住跳过；reasoning 只发给声明能力的模型', async () => {
  const rich = providerOf('rich', 'model-rich', { reasoning: true, structuredOutput: true });
  const { gateway, calls } = gatewayOf([rich], (_provider, options) => {
    if (options.responseFormat) return new Error('HTTP 400: response_format is not supported by this model');
    return '{"content":"ok"}';
  });
  const complete = createGatewayMemoryLlm(() => gateway);
  const first = await complete(messages, { signal: new AbortController().signal, timeoutMs: 5000 });
  assert.equal(first.content, '{"content":"ok"}');
  assert.equal(first.model, 'model-rich');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]?.options.responseFormat, { type: 'json_object' });
  assert.equal(calls[0]?.options.reasoningEffort, 'none');
  assert.equal(calls[1]?.options.responseFormat, undefined);
  assert.equal(calls[1]?.options.reasoningEffort, 'none');
  assert.equal(calls[0]?.purpose, 'memory_extract');

  const second = await complete(messages, { signal: new AbortController().signal, timeoutMs: 5000 });
  assert.equal(second.content, '{"content":"ok"}');
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.options.responseFormat, undefined);
  assert.equal(calls[2]?.options.reasoningEffort, 'none');
});

test('非推理模型不下发 reasoningEffort；健康优先且失败跨 provider 自动故障转移', async () => {
  const plain = providerOf('plain', 'model-a', { reasoning: false, structuredOutput: false });
  const backup = providerOf('backup', 'model-b', { reasoning: false, structuredOutput: false });
  const health = new Map<string, ProviderGatewayHealth>([
    [
      'plain',
      {
        failures: 1,
        authFailed: false,
        lastError: 'HTTP 500',
        lastErrorAt: Date.now(),
        circuitOpenedAt: Date.now(),
        circuitResetAt: Date.now() + 60_000,
      },
    ],
  ]);
  const { gateway, calls } = gatewayOf(
    [plain, backup],
    (provider) => {
      if (provider.id === 'plain') return new Error('HTTP 500 upstream unavailable');
      return '{"content":"fallback"}';
    },
    health,
  );
  const complete = createGatewayMemoryLlm(() => gateway);
  const result = await complete(messages, { signal: new AbortController().signal, timeoutMs: 5000 });
  assert.equal(result.content, '{"content":"fallback"}');
  assert.equal(result.model, 'model-b');
  assert.deepEqual(
    calls.map((item) => item.providerId),
    ['backup'],
  );
  assert.equal('reasoningEffort' in (calls[0]?.options ?? {}), false);
  assert.equal('responseFormat' in (calls[0]?.options ?? {}), false);

  const cold = gatewayOf([plain, backup], (provider) =>
    provider.id === 'plain' ? new Error('HTTP 500 upstream unavailable') : '{"content":"second"}',
  );
  const coldComplete = createGatewayMemoryLlm(() => cold.gateway);
  const fallback = await coldComplete(messages, { signal: new AbortController().signal, timeoutMs: 5000 });
  assert.equal(fallback.model, 'model-b');
  assert.deepEqual(
    cold.calls.map((item) => item.providerId),
    ['plain', 'backup'],
  );
});

test('取消信号：预取消不发起调用，调用中取消不触发跨 provider 故障转移', async () => {
  const first = providerOf('first', 'model-first');
  const second = providerOf('second', 'model-second');
  const { gateway, calls } = gatewayOf([first, second], () => '{"content":"never"}');
  const complete = createGatewayMemoryLlm(() => gateway);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(complete(messages, { signal: aborted.signal, timeoutMs: 5000 }), /Abort/);
  assert.equal(calls.length, 0);

  const controller = new AbortController();
  const mid = gatewayOf([first, second], (provider) => {
    if (provider.id === 'first') {
      controller.abort();
      return new Error('request aborted');
    }
    return '{"content":"should-not-fallback"}';
  });
  const midComplete = createGatewayMemoryLlm(() => mid.gateway);
  await assert.rejects(midComplete(messages, { signal: controller.signal, timeoutMs: 5000 }), /abort/i);
  assert.deepEqual(
    mid.calls.map((item) => item.providerId),
    ['first'],
  );
});

test('记忆抽取 JSON 解析：剥离 think/reasoning 标签、支持 fenced 与正文中裸 JSON，并校验逐字引用', () => {
  const source = '我喜欢使用本地部署的模型来保护隐私。';
  const item = {
    text: '用户偏好本地部署模型以保护隐私',
    kind: 'preference',
    quote: '我喜欢使用本地部署的模型来保护隐私',
    confidence: 0.9,
  };
  const raw = `<thinking>先分析用户意图</thinking>
<reasoning>这里可能有干扰</reasoning>
结果如下：
\`\`\`json
${JSON.stringify({ items: [item] })}
\`\`\``;
  const fenced = parseLlmMemoryItems(raw, source);
  assert.equal(fenced.invalidJson, false);
  assert.equal(fenced.items.length, 1);
  assert.equal(fenced.items[0]?.kind, 'preference');
  assert.equal(fenced.rejectedQuote, 0);

  const bare = parseLlmMemoryItems(`前缀说明 ${JSON.stringify({ items: [item] })} 后缀`, source);
  assert.equal(bare.invalidJson, false);
  assert.equal(bare.items.length, 1);

  const badQuote = parseLlmMemoryItems(JSON.stringify({ items: [{ ...item, quote: '原文中不存在的句子' }] }), source);
  assert.equal(badQuote.items.length, 0);
  assert.equal(badQuote.rejectedQuote, 1);
});
