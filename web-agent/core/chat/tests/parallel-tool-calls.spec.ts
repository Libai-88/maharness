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
    ['agent.toolTimeoutMs', 2000],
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
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'parallel-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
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

function readTool(name: string, onStart: () => void, onFinish: () => void, delayMs = 90): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    name,
    description: `read ${name}`,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler(args) {
      onStart();
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      onFinish();
      return { ok: true, data: { path: String((args as { path?: string }).path ?? ''), tool: name } };
    },
  };
}

function multiToolProvider(calls: { id: string; name: string; args: Record<string, unknown> }[]): ProviderDef {
  let turn = 0;
  return {
    id: 'parallel-provider',
    label: 'parallel-provider',
    defaultModel: 'm',
    async *chat(): AsyncIterable<LLMChunk> {
      turn += 1;
      if (turn === 1) {
        for (const call of calls) {
          yield {
            type: 'tool_call',
            toolCall: { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } },
          };
        }
        yield { type: 'done' };
        return;
      }
      yield { type: 'delta', text: '完成' };
      yield { type: 'done' };
    },
  };
}

test('同一轮连续只读工具并行执行，且事件与结果保持模型调用顺序', async () => {
  const starts: string[] = [];
  const finishes: string[] = [];
  let active = 0;
  let maxActive = 0;
  let entered = 0;
  let release: () => void = () => {};
  const bothEntered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const guard = setTimeout(() => release(), 1500);
  const barrierTool = (name: string, tag: string): ToolDef => ({
    ...readTool(
      name,
      () => {},
      () => {},
    ),
    async handler(args) {
      starts.push(tag);
      active += 1;
      maxActive = Math.max(maxActive, active);
      entered += 1;
      if (entered === 2) release();
      await bothEntered;
      finishes.push(tag);
      active -= 1;
      return { ok: true, data: { path: String((args as { path?: string }).path ?? ''), tool: name } };
    },
  });
  const tools = [barrierTool('read_a', 'a'), barrierTool('read_b', 'b')];
  const events: { type: string; id?: unknown; name?: unknown; args?: unknown }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider: multiToolProvider([
      { id: 'call-a', name: 'read_a', args: { path: 'a' } },
      { id: 'call-b', name: 'read_b', args: { path: 'b' } },
    ]),
    model: 'm',
    messages: [{ role: 'user', content: '同时读两个文件' }],
    traceId: 'parallel-read',
    tools,
  }))
    events.push(event as { type: string; id?: unknown; name?: unknown; args?: unknown });
  clearTimeout(guard);

  assert.equal(maxActive, 2, `两个只读工具必须在彼此完成前同时在途（确定性并发证据），最大并发活跃数 ${maxActive}`);
  assert.deepEqual([...starts].sort(), ['a', 'b']);
  assert.deepEqual([...finishes].sort(), ['a', 'b']);
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_start').map((event) => event.name),
    ['read_a', 'read_b'],
  );
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_result').map((event) => event.id),
    ['call-a', 'call-b'],
  );
});

test('只读工具与写工具同轮出现时写工具仍等待只读前置完成，不并行越权', async () => {
  const order: string[] = [];
  let writeStarted = false;
  const read = readTool(
    'read_first',
    () => {
      order.push('read:start');
      assert.equal(writeStarted, false, '写工具不应在只读工具之前或并行开始');
    },
    () => order.push('read:end'),
    50,
  );
  const write: ToolDef = {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'write',
    outputSchema: {},
    name: 'write_second',
    description: 'write data',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler() {
      writeStarted = true;
      order.push('write:start');
      return { ok: true, data: 'written' };
    },
  };
  for await (const _ of new AgentRunner(kernel(), bus).run({
    provider: multiToolProvider([
      { id: 'call-read', name: 'read_first', args: { path: 'a' } },
      { id: 'call-write', name: 'write_second', args: { path: 'b' } },
    ]),
    model: 'm',
    messages: [{ role: 'user', content: '先读后写' }],
    traceId: 'parallel-read-write',
    tools: [read, write],
  })) {
    /* consume */
  }
  assert.deepEqual(order, ['read:start', 'read:end', 'write:start']);
});
