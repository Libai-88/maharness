import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunner } from '../agent';
import type {
  AgentEvent,
  EventBusLike,
  KernelLike,
  LLMChunk,
  ProviderDef,
  StepHandle,
  ToolDef,
  TraceStepInit,
} from '../../../kernel/types';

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
    ['agent.reasoningBudget', 640],
    ['agent.reasoningTotalBudget', 2000],
    ['agent.maxTurns', 4],
    ['agent.thinkInEnglish', false],
    ['sandboxRoot', process.cwd()],
  ]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: {
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'final-turn', finish: () => {}, fail: () => {}, cancel: () => {} }),
    } as unknown as KernelLike['trace'],
    cache: {
      l1Enabled: false,
      recordPrefixRepeat: () => {},
      recordProviderCacheHit: () => {},
      recordSavedCost: () => {},
    } as unknown as KernelLike['cache'],
    budget: { recordTask: () => {} } as unknown as KernelLike['budget'],
    plugins: { capabilities: (): [] => [] } as unknown as KernelLike['plugins'],
  } as KernelLike;
}

function tool(calls: string[]): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    outputSchema: {},
    name: 'echo',
    description: 'echo',
    parameters: { type: 'object' },
    sideEffect: 'read',
    async handler() {
      calls.push('echo');
      return { ok: true, content: 'ok' };
    },
  } as ToolDef;
}

type Sentinel = { toolsSeen: number[] };

function scriptedProvider(script: Array<'tool' | 'text' | 'empty'>, sentinel: Sentinel): ProviderDef {
  let call = 0;
  return {
    id: 'final-turn',
    label: 'final-turn',
    defaultModel: 'm',
    async *chat(_messages, options): AsyncIterable<LLMChunk> {
      sentinel.toolsSeen.push(options?.tools?.length ?? -1);
      call += 1;
      const step = script[Math.min(call - 1, script.length - 1)];
      if (step === 'tool') {
        yield { type: 'tool_call', toolCall: { id: `call-${call}`, type: 'function', function: { name: 'echo', arguments: '{}' } } };
      } else if (step === 'text') {
        yield { type: 'delta', text: 'done' };
      }
      yield { type: 'done' };
    },
  };
}

async function drive(opts: {
  script: Array<'tool' | 'text' | 'empty'>;
  maxTurns: number;
  sentinel: Sentinel;
  toolCalls: string[];
  turnOffset?: number;
  resumeRemaining?: boolean;
}): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider: scriptedProvider(opts.script, opts.sentinel),
    model: 'm',
    messages: [{ role: 'user', content: 'do it' }],
    traceId: 'final-turn',
    maxTurns: opts.maxTurns,
    turnOffset: opts.turnOffset,
    resumeRemaining: opts.resumeRemaining,
    tools: [tool(opts.toolCalls)],
  })) {
    events.push(event);
  }
  return events;
}

describe('最后一轮禁用工具', () => {
  test('最后一轮不下发工具目录，硬要的工具调用不在该轮执行；空正文触发一次有界恢复后仍空才报错', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const toolCalls: string[] = [];
    const events = await drive({ script: ['tool'], maxTurns: 2, sentinel, toolCalls });
    assert.deepEqual(
      sentinel.toolsSeen.map((count) => count > 0),
      [true, false, true, false],
      '收尾轮禁工具 → 空正文恢复轮重新启用工具 → 恢复轮收尾再次禁工具',
    );
    assert.equal(toolCalls.length, 2, '收尾轮被拦截的工具调用不执行，恢复轮的工具调用正常执行');
    const retries = events.filter((event) => event.type === 'retry');
    assert.ok(retries.some((event) => event.type === 'retry' && /收尾轮未返回正文/.test(event.detail ?? '')));
    const error = events.find((event) => event.type === 'error');
    assert.ok(error && error.type === 'error' && /最后一轮已禁用工具/.test(error.error));
  });

  test('收尾轮空正文恢复：追加 2 轮、重新启用工具，模型补做工具后能在收尾轮给出正文', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const toolCalls: string[] = [];
    const events = await drive({ script: ['tool', 'empty', 'tool', 'text'], maxTurns: 2, sentinel, toolCalls });
    assert.deepEqual(
      sentinel.toolsSeen.map((count) => count > 0),
      [true, false, true, false],
    );
    assert.equal(toolCalls.length, 2, '恢复轮的工具调用被执行');
    assert.ok(!events.some((event) => event.type === 'error'), '恢复成功后不再报 EMPTY_RESPONSE');
    const answered = events.find((event) => event.type === 'assistant_done');
    assert.ok(answered && answered.type === 'assistant_done');
    assert.equal(answered.forcedFinal, true, '恢复后的最终回答仍标记 forcedFinal');
  });

  test('最后一轮返回正文即收尾，不再多花一次调用', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const toolCalls: string[] = [];
    const events = await drive({ script: ['tool', 'text'], maxTurns: 2, sentinel, toolCalls });
    assert.equal(sentinel.toolsSeen[1], 0);
    const answered = events.find((event) => event.type === 'assistant_done');
    assert.ok(answered && answered.type === 'assistant_done');
    assert.equal(answered.forcedFinal, true, '最后一轮答复应带 forcedFinal，供运行状态区分「被迫收尾」');
    assert.equal(toolCalls.length, 1);
  });

  test('预算充足时的正常答复不带 forcedFinal', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const events = await drive({ script: ['text'], maxTurns: 3, sentinel, toolCalls: [] });
    const answered = events.find((event) => event.type === 'assistant_done');
    assert.ok(answered && answered.type === 'assistant_done');
    assert.equal(answered.forcedFinal, false);
  });

  test('预算充足时最后一轮以外仍带工具', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const events = await drive({ script: ['tool', 'tool', 'text'], maxTurns: 3, sentinel, toolCalls: [] });
    assert.deepEqual(
      sentinel.toolsSeen.map((count) => count > 0),
      [true, true, false],
    );
    assert.ok(events.some((event) => event.type === 'assistant_done'));
  });

  test('预算只有一次调用时保留工具（否则该 run 必然空转）', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const toolCalls: string[] = [];
    await drive({ script: ['tool'], maxTurns: 1, sentinel, toolCalls });
    assert.ok(sentinel.toolsSeen[0]! > 0);
    assert.equal(toolCalls.length, 1);
  });

  test('恢复后只剩一轮时禁用工具并带 forcedFinal', async () => {
    const sentinel: Sentinel = { toolsSeen: [] };
    const events = await drive({ script: ['text'], maxTurns: 1, turnOffset: 4, resumeRemaining: true, sentinel, toolCalls: [] });
    assert.equal(sentinel.toolsSeen[0], 0);
    const answered = events.find((event) => event.type === 'assistant_done');
    assert.ok(answered && answered.type === 'assistant_done');
    assert.equal(answered.forcedFinal, true);
  });
});
