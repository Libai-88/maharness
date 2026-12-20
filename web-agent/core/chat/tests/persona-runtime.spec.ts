import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  EventBusLike,
  KernelLike,
  LLMChunk,
  LLMMessage,
  ProviderDef,
  StepHandle,
  ToolDef,
  TraceStepInit,
} from '../../../kernel/types';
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

function tool(name: string): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    name,
    description: `${name} ${'工具描述'.repeat(200)}`,
    parameters: { type: 'object', properties: {} },
    async handler() {
      return { ok: true, data: name };
    },
  };
}

test('manage_tools enable 后，ephemeralContext 立即收到新启用工具名并按尾部临时上下文注入', async () => {
  let calls = 0;
  const sent: LLMMessage[][] = [];
  const provider: ProviderDef = {
    id: 'persona-runtime-provider',
    label: 'persona-runtime-provider',
    defaultModel: 'm',
    async *chat(messages): AsyncIterable<LLMChunk> {
      sent.push([...messages]);
      calls += 1;
      if (calls < 2) {
        yield {
          type: 'tool_call',
          toolCall: {
            id: `enable-doc-${calls}`,
            type: 'function',
            function: { name: 'manage_tools', arguments: '{"action":"enable","names":["read_document_content"]}' },
          },
        };
      } else {
        yield { type: 'delta', text: 'done' };
      }
      yield { type: 'done' };
    },
  };
  const seen: string[][] = [];
  const events: { type: string }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '先读文件' }],
    traceId: 'persona-runtime',
    runId: 'persona-runtime',
    harnessProfile: 'guided',
    maxTurns: 3,
    contextWindow: 8000,
    tools: [tool('read_document_content'), tool('dummy_a'), tool('dummy_b'), tool('dummy_c')],
    ephemeralContext: ({ activeTools }) => {
      seen.push([...activeTools]);
      return activeTools.includes('read_document_content')
        ? [
            {
              role: 'user',
              content: '【文档规则】只在文档工具加载后注入。',
              context: {
                id: 'document-rules',
                source: 'plugin-persona:document-rules',
                scope: 'runtime',
                trust: 'reference',
                retention: 'ephemeral',
              },
            },
          ]
        : [];
    },
  }))
    events.push(event as { type: string });

  assert.equal(calls, 2);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].includes('read_document_content'), false);
  assert.equal(seen[1].includes('read_document_content'), true);
  assert.doesNotMatch(sent[0].map((message) => message.content ?? '').join('\n'), /文档规则/);
  assert.equal(
    sent[1]
      .map((message) => message.content ?? '')
      .join('\n')
      .match(/文档规则/g)?.length,
    1,
  );
  // 尾部临时上下文位于发送序列末尾，不写回后续轮次历史
  assert.equal(sent[1].at(-1)?.content, '【文档规则】只在文档工具加载后注入。');
  assert.equal(events.filter((event) => event.type === 'error').length, 0);
});
