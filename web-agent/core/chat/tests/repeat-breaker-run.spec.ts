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
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'repeat-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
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

test('AgentRunner 在连续三次同工具同参数同结果后停止，不再发起第四次', async () => {
  let calls = 0;
  const provider: ProviderDef = {
    id: 'repeat-provider',
    label: 'repeat-provider',
    defaultModel: 'm',
    async *chat(): AsyncIterable<LLMChunk> {
      calls += 1;
      yield {
        type: 'tool_call',
        toolCall: { id: `call-${calls}`, type: 'function', function: { name: 'read_same', arguments: '{"path":"a.txt"}' } },
      };
      yield { type: 'done' };
    },
  };
  let handlerCalls = 0;
  const tool: ToolDef = {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    name: 'read_same',
    description: 'read same file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler() {
      handlerCalls += 1;
      return { ok: true, data: 'same-content' };
    },
  };
  const events: { type: string; [key: string]: unknown }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '反复读取同一个文件' }],
    traceId: 'repeat-breaker-run',
    maxTurns: 10,
    tools: [tool],
  }))
    events.push(event as { type: string; [key: string]: unknown });

  assert.equal(handlerCalls, 3);
  assert.equal(events.filter((event) => event.type === 'tool_start').length, 3);
  const error = events.find((event) => event.type === 'error');
  assert.equal(error?.kind, 'tool-loop');
  assert.equal(error?.code, 'REPEATED_TOOL_CALL');
  assert.match(String(error?.error), /连续 3 次调用 read_same/);
});
