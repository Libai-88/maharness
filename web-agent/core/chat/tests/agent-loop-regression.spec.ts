import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBusLike, KernelLike, LLMChunk, ProviderDef, StepHandle, ToolDef, TraceStepInit } from '../../../kernel/types';
import { AgentRunner } from '../agent';

const bus: EventBusLike = {
  on: () => () => {},
  emit: () => {},
  emitAsync: async () => {},
  serial: async () => undefined,
  bail: () => undefined,
  parallel: async () => {},
  waterfall: async () => undefined as never,
  onPhase: () => () => {},
};

function kernel(): KernelLike {
  const config = new Map<string, unknown>([
    ['agent.toolTimeoutMs', 1000],
    ['agent.maxTurns', 10],
    ['agent.maxRepeatedToolCalls', 3],
    ['sandboxRoot', process.cwd()],
  ]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: {
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'loop-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
    } as unknown as KernelLike['trace'],
    cache: {
      l1Enabled: false,
      l1Get: async () => ({ hit: false }),
      l1Set: async () => {},
      recordPrefixRepeat: () => {},
      recordProviderCacheHit: () => {},
      recordSavedCost: () => {},
    } as unknown as KernelLike['cache'],
    budget: { recordTask: () => {} } as unknown as KernelLike['budget'],
    plugins: { capabilities: (): [] => [] } as unknown as KernelLike['plugins'],
  };
}

function providerOf(chat: () => AsyncIterable<LLMChunk>): ProviderDef {
  return { id: 'loop-provider', label: 'loop-provider', defaultModel: 'm', chat };
}

const echoTool: ToolDef = {
  version: '2.0.0',
  permissions: [],
  sideEffect: 'read',
  outputSchema: {},
  name: 'echo',
  description: 'echo input',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async handler(args) {
    return { ok: true, data: `echo:${String((args as { text?: string }).text ?? '')}` };
  },
};

test('缓存结算钩子按真实缓存价计算成本与净节省', async () => {
  let settle: ((usage: Extract<LLMChunk, { type: 'usage' }>) => unknown) | undefined;
  const provider: ProviderDef = {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    prices: { in: 1, out: 2 },
    priceSource: 'configured',
    async *chat(_messages, opts) {
      settle = opts.settleUsage;
      yield { type: 'usage', input: 1000, output: 100, cachedInput: 400, missInput: 600, cacheFeedback: 'reported' };
      yield { type: 'done' };
    },
  };
  for await (const _ of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'hi' }],
    traceId: 'cache-settle',
  })) {
    /* consume */
  }
  assert.ok(settle);
  if (!settle) return;
  const settled = settle({
    type: 'usage',
    input: 1_000_000,
    output: 0,
    cachedInput: 400_000,
    missInput: 600_000,
    cacheFeedback: 'reported',
  }) as {
    cost: number;
    feedback: string;
    grossSaved?: number;
    netSaved?: number;
  };
  assert.equal(settled.feedback, 'reported');
  // DeepSeek read=0.1×：0.6M 未命中 + 0.4M×0.1 = 0.64；基线 1；毛省 0.4、净省 0.36
  assert.ok(Math.abs(settled.cost - 0.64) < 1e-9);
  assert.ok(Math.abs((settled.grossSaved ?? 0) - 0.4) < 1e-9);
  assert.ok(Math.abs((settled.netSaved ?? 0) - 0.36) < 1e-9);
});

test('工具循环：执行工具后把结果回填并产出最终答复', async () => {
  let calls = 0;
  let handled = 0;
  const tool = {
    ...echoTool,
    handler: async () => {
      handled += 1;
      return { ok: true, data: 'echo:hi' };
    },
  };
  const provider = providerOf(async function* () {
    calls += 1;
    if (calls === 1) {
      yield { type: 'tool_call', toolCall: { id: 'c1', type: 'function', function: { name: 'echo', arguments: '{"text":"hi"}' } } };
      yield { type: 'done' };
      return;
    }
    yield { type: 'delta', text: '完成' };
    yield { type: 'done' };
  });
  const done: { content?: string }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '调用 echo 再回答' }],
    traceId: 'loop-tool',
    tools: [tool],
  })) {
    if (event.type === 'assistant_done') done.push(event as { content?: string });
  }
  assert.equal(handled, 1);
  assert.equal(done.length, 1);
  assert.equal(done[0]?.content, '完成');
});

test('中止：信号已中止时直接返回 aborted，不调用模型', async () => {
  let calls = 0;
  const provider = providerOf(async function* () {
    calls += 1;
    yield { type: 'delta', text: '不应发生' };
    yield { type: 'done' };
  });
  const controller = new AbortController();
  controller.abort();
  const kinds: unknown[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '停下' }],
    traceId: 'loop-abort',
    signal: controller.signal,
  })) {
    if (event.type === 'error') kinds.push((event as { kind?: string }).kind);
  }
  assert.deepEqual(kinds, ['aborted']);
  assert.equal(calls, 0);
});

test('预算熔断：额度为 0 时发出 budget_hit 并停止', async () => {
  let calls = 0;
  const provider = providerOf(async function* () {
    calls += 1;
    yield { type: 'delta', text: '不应发生' };
    yield { type: 'done' };
  });
  const types: string[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '预算为零' }],
    traceId: 'loop-budget',
    costBudget: 0,
  })) {
    types.push(event.type);
  }
  assert.equal(calls, 0);
  assert.deepEqual(types, ['budget_hit', 'error']);
});

test('流式收尾：分片正文按序拼接后产出 assistant_done', async () => {
  const provider = providerOf(async function* () {
    yield { type: 'delta', text: '你好' };
    yield { type: 'delta', text: '世界' };
    yield { type: 'done' };
  });
  const answers: { content?: string }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '打个招呼' }],
    traceId: 'loop-stream',
  })) {
    if (event.type === 'assistant_done') answers.push(event as { content?: string });
  }
  assert.equal(answers.length, 1);
  assert.equal(answers[0]?.content, '你好世界');
});
