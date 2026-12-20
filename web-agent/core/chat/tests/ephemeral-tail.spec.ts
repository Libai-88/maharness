import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBusLike, KernelLike, LLMChunk, LLMMessage, ProviderDef, StepHandle, TraceStepInit } from '../../../kernel/types';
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
    ['agent.maxTurns', 5],
    ['sandboxRoot', process.cwd()],
  ]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: {
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'runtime-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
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

function replyProvider(sent: LLMMessage[][]): ProviderDef {
  return {
    id: 'prefix-stability-provider',
    label: 'prefix-stability-provider',
    defaultModel: 'm',
    async *chat(messages): AsyncIterable<LLMChunk> {
      sent.push(messages.map((message) => ({ ...message })));
      yield { type: 'delta', text: 'ok' };
      yield { type: 'done' };
    },
  };
}

const ephemeral = (content: string): LLMMessage => ({
  role: 'user',
  content,
  context: { id: `ephemeral:${content}`, source: 'runtime-ephemeral', scope: 'runtime', trust: 'core', retention: 'ephemeral' },
});

test('ephemeralContext 只追加在发送副本尾部，不写回历史也不进入同步增量', async () => {
  const sent: LLMMessage[][] = [];
  const synced: { role: string; content: string | null }[] = [];
  const stableContext: LLMMessage[] = [
    {
      role: 'user',
      content: '稳定常驻规则',
      context: { id: 'stable-persona', source: 'plugin-persona:stable', scope: 'workspace', trust: 'reference', retention: 'required' },
    },
  ];
  const provider = replyProvider(sent);
  const runner = new AgentRunner(kernel(), bus);

  const run = async (traceId: string, messages: LLMMessage[], tail: LLMMessage[]) => {
    for await (const _event of runner.run({
      provider,
      model: 'm',
      messages,
      traceId,
      runId: traceId,
      sessionId: 's1',
      harnessProfile: 'guided',
      maxTurns: 2,
      tools: [],
      systemPrompt: 'SYS',
      contextMessages: stableContext,
      ephemeralContext: () => tail,
      onHistorySync: (increment) => {
        for (const message of increment) synced.push({ role: message.role, content: message.content });
      },
    })) {
      /* drain */
    }
  };

  await run('run-1', [{ role: 'user', content: '第一问' }], [ephemeral('时钟1'), ephemeral('激活规则A')]);
  await run(
    'run-2',
    [
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: '第二问' },
    ],
    [ephemeral('时钟2'), ephemeral('激活规则B')],
  );

  assert.equal(sent.length, 2);
  const [first, second] = sent;
  // 稳定头：system prompt + 稳定上下文 + 首条用户消息，两次 Run 逐字节一致
  assert.deepEqual(second.slice(0, 3), first.slice(0, 3));
  // 尾部临时上下文：在最后一条历史消息之后追加，且不进入历史/同步
  const firstTailIndex = first.findIndex((message) => message.content === '时钟1');
  assert.ok(firstTailIndex > first.findIndex((message) => message.content === '第一问'));
  assert.equal(first.at(-1)?.content, '激活规则A');
  assert.equal(second.at(-1)?.content, '激活规则B');
  assert.equal(
    first.some((message) => message.content === '激活规则B'),
    false,
  );
  assert.equal(
    synced.some((message) => (message.content ?? '').includes('时钟') || (message.content ?? '').includes('激活规则')),
    false,
  );
});
