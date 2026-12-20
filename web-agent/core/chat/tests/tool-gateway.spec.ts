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

function tool(name: string, sideEffect: ToolDef['sideEffect'] = 'read', handler?: ToolDef['handler']): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect,
    outputSchema: {},
    name,
    description: `${name} ${'网关工具描述'.repeat(300)}`,
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    async handler(args) {
      return handler ? handler(args, {} as never) : { ok: true, data: { name, args } };
    },
  };
}

function scriptedProvider(calls: Array<LLMMessage[]>, script: (turn: number) => LLMChunk[], payloads?: string[]): ProviderDef {
  let turn = 0;
  return {
    id: 'gateway-provider',
    label: 'gateway-provider',
    defaultModel: 'm',
    async *chat(messages, options): AsyncIterable<LLMChunk> {
      calls.push([...messages]);
      payloads?.push(
        JSON.stringify(
          ((options?.tools ?? []) as { name?: string; description?: string; parameters?: unknown }[]).map((item) => ({
            name: item.name,
            description: item.description,
            parameters: item.parameters,
          })),
        ),
      );
      const chunks = script(turn++);
      for (const chunk of chunks) yield chunk;
      yield { type: 'done' };
    },
  };
}

const gatewayCall = (id: string, name: string, args: Record<string, unknown>): LLMChunk => ({
  type: 'tool_call',
  toolCall: {
    id,
    type: 'function',
    function: { name: 'manage_tools', arguments: JSON.stringify({ action: 'call', name, arguments: args }) },
  },
});
const enableCall = (id: string, names: string[]): LLMChunk => ({
  type: 'tool_call',
  toolCall: { id, type: 'function', function: { name: 'manage_tools', arguments: JSON.stringify({ action: 'enable', names }) } },
});

test('manage_tools.call 解包执行目标工具：payload 不变、事件/账本用目标名、结果回填原 tool_call_id', async () => {
  const calls: LLMMessage[][] = [];
  const payloads: string[] = [];
  const received: unknown[] = [];
  const target = tool('update_document_content', 'write', async (args) => {
    received.push(args);
    return { ok: true, data: 'DOC-CONTENT' };
  });
  const filler = tool('filler_x');
  const journalStarts: string[] = [];
  const effectKeys: string[] = [];
  const provider = scriptedProvider(
    calls,
    (turn) => {
      if (turn === 0) return [enableCall('enable-1', ['update_document_content'])];
      if (turn === 1) return [gatewayCall('gw-1', 'update_document_content', { path: 'a.md' })];
      return [{ type: 'delta', text: 'done' }];
    },
    payloads,
  );
  const events: { type: string; name?: string; ok?: boolean; summary?: string }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '读文档' }],
    traceId: 'gateway-1',
    runId: 'gateway-1',
    executionId: 'exec-1',
    harnessProfile: 'guided',
    maxTurns: 4,
    contextWindow: 8000,
    tools: [target, filler, tool('filler_y'), tool('filler_z')],
    toolJournal: {
      start: (_id: string, name: string) => {
        journalStarts.push(name);
      },
      finish: () => {},
    } as never,
    effectJournal: {
      claim: (key: string) => {
        effectKeys.push(key);
        return { state: 'new' as const };
      },
      complete: () => {},
    },
  })) {
    events.push(event as never);
  }

  assert.equal(calls.length, 3);
  // enable 之后模型 payload（tools schema）逐字节不变，目标工具不进入 payload
  assert.equal(payloads.length, 3);
  assert.equal(payloads[1], payloads[0]);
  assert.equal(payloads[2], payloads[0]);
  assert.doesNotMatch(payloads[0], /update_document_content/);
  assert.deepEqual(received, [{ path: 'a.md' }]);
  const toolStarts = events.filter((event) => event.type === 'tool_start' && event.name === 'update_document_content');
  assert.equal(toolStarts.length, 1);
  const result = events.find((event) => event.type === 'tool_result' && event.name === 'update_document_content');
  assert.ok(result && result.ok === true);
  // 账本 name 用目标工具名，effectKey 用目标名
  assert.ok(journalStarts.includes('update_document_content'));
  assert.ok(effectKeys.some((key) => key.includes(':update_document_content:')));
  // 历史里 assistant 仍是 manage_tools 调用，tool 回填挂在原 tool_call_id 上
  const historyTool = calls[2].find((message) => message.role === 'tool' && message.tool_call_id === 'gw-1');
  assert.ok(historyTool);
  assert.match(historyTool?.content ?? '', /DOC-CONTENT/);
  const assistant = calls[2].filter((message) => message.role === 'assistant' && message.tool_calls?.length).at(-1);
  assert.equal(assistant?.tool_calls?.[0]?.function.name, 'manage_tools');
});

test('manage_tools.call：未启用/未授权目标拒绝，只读角色拒绝写工具', async () => {
  const calls: LLMMessage[][] = [];
  let writeCalls = 0;
  const writeTool = tool('write_it', 'write', async () => {
    writeCalls++;
    return { ok: true };
  });
  const provider = scriptedProvider(calls, (turn) => {
    if (turn === 0) return [gatewayCall('gw-disabled', 'write_it', {})];
    if (turn === 1) return [gatewayCall('gw-unknown', 'no_such_tool', {})];
    if (turn === 2) return [enableCall('enable-1', ['write_it'])];
    if (turn === 3) return [gatewayCall('gw-readonly', 'write_it', {})];
    return [{ type: 'delta', text: 'done' }];
  });
  const events: { type: string; name?: string; summary?: string }[] = [];
  for await (const event of new AgentRunner(kernel(), bus).run({
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '执行' }],
    traceId: 'gateway-2',
    runId: 'gateway-2',
    principalRole: 'readonly',
    harnessProfile: 'guided',
    maxTurns: 6,
    contextWindow: 8000,
    tools: [writeTool, tool('filler_x'), tool('filler_y')],
  })) {
    events.push(event as never);
  }
  const results = events.filter((event) => event.type === 'tool_result');
  assert.equal(writeCalls, 0);
  const debug = JSON.stringify(events.map((event) => ({ type: event.type, name: event.name, summary: event.summary })));
  assert.ok(
    results.some((event) => event.name === 'write_it' && /未启用|已释放/.test(event.summary ?? '')),
    debug,
  );
  assert.ok(
    results.some((event) => event.name === 'no_such_tool' && /不存在或未授权/.test(event.summary ?? '')),
    debug,
  );
  assert.ok(
    results.some((event) => event.name === 'write_it' && /无权/.test(event.summary ?? '')),
    debug,
  );
});
