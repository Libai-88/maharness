import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compactHistory, SUMMARY_MARK } from '../compact';
import { compactBeforeCall } from '../agent-model-budget';
import { previewCacheSettlement } from '../cache/settle-accounting';
import type { ChatOptions, LLMMessage, ProviderDef, RunOptions, ToolDef } from '../../../kernel/plugin-api';

const RUNTIME_PROMPT = '【运行时哨兵】以工具返回为事实来源，不编造结果。';

const longDialog = (n: number): LLMMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第 ${i} 条历史消息：这是一段用于把上下文推过预算的长文本，内容本身无意义。`,
  }));

interface Capture {
  messages: LLMMessage[];
  options: ChatOptions;
}

function captureProvider(handler: (capture: Capture, call: number) => AsyncIterable<{ type: string; [key: string]: unknown }>): {
  provider: ProviderDef;
  captures: Capture[];
} {
  const captures: Capture[] = [];
  let call = 0;
  const provider: ProviderDef = {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    protocol: 'openai',
    priceSource: 'configured',
    prices: { in: 1, out: 2 },
    async *chat(messages, options) {
      const capture: Capture = { messages: [...messages], options };
      captures.push(capture);
      for await (const chunk of handler(capture, ++call)) yield chunk as never;
    },
  };
  return { provider, captures };
}

const reply = (text: string) =>
  (async function* () {
    yield { type: 'delta', text };
    yield { type: 'usage', input: 1000, output: 100, cachedInput: 800, missInput: 200, cacheFeedback: 'reported' };
    yield { type: 'done' };
  })();

const sampleTool: ToolDef = {
  name: 'sample_tool',
  version: '1.0.0',
  description: 'sample',
  permissions: [],
  sideEffect: 'read',
  parameters: { type: 'object' },
  outputSchema: { type: 'object' },
  handler: async () => ({ ok: true, data: {} }),
};

describe('compactHistory：前缀复用压缩', () => {
  it('前缀与主请求一致，尾部追加 compaction-instruction，并按缓存价计费', async () => {
    const { provider, captures } = captureProvider(() => reply(`${SUMMARY_MARK}压缩后的摘要。`));
    const history: LLMMessage[] = [{ role: 'system', content: RUNTIME_PROMPT }, ...longDialog(10)];
    const usages: { input: number; output: number; cost: number }[] = [];
    const result = await compactHistory(history, 100, {
      provider,
      model: 'deepseek-chat',
      onUsage: (usage) => usages.push(usage),
      reusePrefix: {
        systemPrompt: RUNTIME_PROMPT,
        tools: [sampleTool],
        reasoningEffort: 'medium',
        sessionId: 'session-1',
        promptCacheLineage: 'lineage-1',
      },
    });

    assert.equal(result.mode, 'compact');
    assert.equal(captures.length, 1);
    const capture = captures[0];
    assert.ok(capture);
    const instruction = capture.messages.at(-1);
    assert.ok(instruction);
    assert.equal(instruction.role, 'user');
    assert.equal(instruction.context?.source, 'compaction-instruction');
    assert.equal(instruction.context?.retention, 'ephemeral');
    assert.match(String(instruction.content), /【历史摘要】/);
    assert.deepEqual(capture.messages.slice(0, -1), history.slice(0, capture.messages.length - 1));
    assert.deepEqual(capture.options.tools, [sampleTool]);
    assert.equal(capture.options.toolChoice, 'none');
    assert.equal(capture.options.reasoningEffort, 'medium');
    assert.equal(capture.options.cachePlan?.lineage, 'lineage-1');

    assert.equal(usages.length, 1);
    const billed = usages[0];
    assert.ok(billed);
    const plan = capture.options.cachePlan;
    assert.ok(plan);
    const expected = previewCacheSettlement({
      activeProvider: provider,
      activeModel: 'deepseek-chat',
      tIn: 1000,
      tOut: 100,
      usage: { input: 1000, output: 100, cachedInput: 800, missInput: 200, cacheFeedback: 'reported' },
      cachePlan: plan,
    });
    assert.ok(expected && expected.feedback === 'reported');
    assert.ok(Math.abs(billed.cost - expected.actualCost) < 1e-12, '应按真实缓存价而非全价计费');
    assert.ok(billed.cost < (1000 * 1 + 100 * 2) / 1_000_000, '缓存命中成本应低于全价');
  });

  it('前缀模式失败自动回退 detached 摘要', async () => {
    const { provider, captures } = captureProvider((_capture, call) => {
      if (call === 1) throw new Error('prefix route unavailable');
      return reply(`${SUMMARY_MARK}回退摘要。`);
    });
    const history: LLMMessage[] = [{ role: 'system', content: RUNTIME_PROMPT }, ...longDialog(10)];
    const result = await compactHistory(history, 100, {
      provider,
      model: 'deepseek-chat',
      reusePrefix: { systemPrompt: RUNTIME_PROMPT, tools: [sampleTool] },
    });

    assert.equal(result.mode, 'compact');
    assert.equal(captures.length, 2, '前缀失败后应再走一次 detached 摘要');
    const firstCapture = captures[0];
    const secondCapture = captures[1];
    assert.ok(firstCapture && secondCapture);
    assert.equal(firstCapture.options.tools?.length, 1);
    assert.equal(firstCapture.options.toolChoice, 'none');
    assert.equal(secondCapture.options.tools, undefined);
    assert.match(String(secondCapture.messages[0]?.content), /会话历史摘要器/);
    assert.ok(String(result.messages.at(-1)?.content ?? '').startsWith(SUMMARY_MARK));
  });

  it('无 reusePrefix 时保持 detached 旧行为', async () => {
    const { provider, captures } = captureProvider(() => reply(`${SUMMARY_MARK}旧路径摘要。`));
    const history: LLMMessage[] = [{ role: 'system', content: RUNTIME_PROMPT }, ...longDialog(10)];
    const result = await compactHistory(history, 100, { provider, model: 'deepseek-chat' });
    assert.equal(result.mode, 'compact');
    assert.equal(captures.length, 1);
    const oldCapture = captures[0];
    assert.ok(oldCapture);
    assert.equal(oldCapture.options.tools, undefined);
    assert.equal(oldCapture.messages[0]?.role, 'system');
  });
});

describe('compactBeforeCall：透传压缩请求上下文', () => {
  it('预算内压缩把 systemPrompt / tools / sessionId / lineage / reasoningEffort 传给 compactFn', async () => {
    const captured: unknown[] = [];
    const opts = {
      runId: 'run-1',
      sessionId: 'session-1',
      promptCacheLineage: 'lineage-1',
      reasoningEffort: 'high',
      compactFn: async (_history: LLMMessage[], _max?: number, _signal?: AbortSignal, _onUsage?: unknown, request?: unknown) => {
        captured.push(request);
        return [{ role: 'user', content: `${SUMMARY_MARK}摘要` }];
      },
    } as unknown as RunOptions;
    const provider: ProviderDef = {
      id: 'deepseek',
      label: 'DeepSeek',
      defaultModel: 'deepseek-chat',
      priceSource: 'configured',
      prices: { in: 1, out: 2 },
      models: [
        {
          modelId: 'deepseek-chat',
          contextWindow: 400,
          maxOutput: 100,
          vision: false,
          tools: true,
          reasoning: false,
          priceIn: 1,
          priceOut: 2,
          enabled: true,
          source: 'manual',
        },
      ],
      async *chat() {
        yield { type: 'done' };
      },
    };
    const meter = { input: 0, output: 0, cost: 0 };
    const compacted = await compactBeforeCall({
      opts,
      provider,
      model: 'deepseek-chat',
      history: [{ role: 'system', content: RUNTIME_PROMPT }, ...longDialog(10)],
      systemPrompt: RUNTIME_PROMPT,
      toolDefs: [sampleTool],
      schemas: [{ name: sampleTool.name, description: sampleTool.description, parameters: sampleTool.parameters }],
      meter,
      contextWindow: 400,
      turn: 0,
    });
    assert.equal(compacted, true);
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0], {
      systemPrompt: RUNTIME_PROMPT,
      tools: [sampleTool],
      reasoningEffort: 'high',
      sessionId: 'session-1',
      promptCacheLineage: 'lineage-1',
    });
  });

  it('历史本身未超预算但叠加工具面后超限时仍执行压缩，不因无效预算直接抛容量错误', async () => {
    let summaryCalls = 0;
    const provider: ProviderDef = {
      id: 'deepseek',
      label: 'DeepSeek',
      defaultModel: 'm',
      priceSource: 'configured',
      prices: { in: 1, out: 2 },
      models: [
        {
          modelId: 'm',
          contextWindow: 400,
          maxOutput: 100,
          vision: false,
          tools: true,
          reasoning: false,
          priceIn: 1,
          priceOut: 2,
          enabled: true,
          source: 'manual',
        },
      ],
      async *chat() {
        summaryCalls++;
        yield { type: 'delta', text: `${SUMMARY_MARK}压缩摘要` };
        yield { type: 'done' };
      },
    };
    const opts = {
      runId: 'run-tool-overflow',
      compactFn: async (history: LLMMessage[], maxTokens?: number) =>
        (await compactHistory(history, maxTokens ?? 0, { provider, model: 'm' })).messages,
    } as unknown as RunOptions;
    const history = [{ role: 'system', content: RUNTIME_PROMPT } as LLMMessage, ...longDialog(6)];
    const compacted = await compactBeforeCall({
      opts,
      provider,
      model: 'm',
      history,
      systemPrompt: RUNTIME_PROMPT,
      toolDefs: [],
      schemas: [{ name: 'heavy_tool', description: 'x '.repeat(500), parameters: { type: 'object' } }],
      meter: { input: 0, output: 0, cost: 0 },
      contextWindow: 400,
      turn: 0,
    });
    assert.equal(compacted, true);
    assert.equal(summaryCalls, 1);
    assert.ok(history.length < 7, '压缩后历史应缩短');
  });
});
