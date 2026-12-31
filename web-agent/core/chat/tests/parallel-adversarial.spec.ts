import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AgentEvent,
  AgentHookCtx,
  EventBusLike,
  KernelLike,
  LLMChunk,
  ProviderDef,
  StepHandle,
  ToolContext,
  ToolDef,
  ToolResult,
  TraceStepInit,
} from '../../../kernel/types';
import type { ToolExecutionJournal } from '../../../kernel/tool-journal';
import { AgentRunner } from '../agent';

type EmitHandler = (event: { type?: string; data?: unknown }) => void;
type HookHandler = (ctx: AgentHookCtx) => void;

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function makeBus(hooks: { onEmit?: EmitHandler; onHook?: HookHandler } = {}): EventBusLike {
  return {
    on: () => () => {},
    emit: (event: { type?: string; data?: unknown }) => hooks.onEmit?.(event),
    emitAsync: async () => {},
    serial: async () => undefined,
    bail: () => undefined,
    parallel: async () => {},
    waterfall: async <T = unknown>(type: string, ...args: unknown[]): Promise<T> => {
      const data = args[0];
      if (type === 'agent.before_tool') hooks.onHook?.(data as AgentHookCtx);
      return (args[args.length - 1] ?? data) as T;
    },
    onPhase: () => () => {},
  };
}

function makeKernel(configValues: Record<string, unknown> = {}): KernelLike {
  const config = new Map<string, unknown>([
    ['agent.toolTimeoutMs', 2000],
    ['agent.maxTurns', 10],
    ['agent.maxRepeatedToolCalls', 3],
    ['sandboxRoot', process.cwd()],
    ...Object.entries(configValues),
  ]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: {
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'adv-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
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

/** 按轮次脚本回放：数组项生成 tool_calls，'text' 直接收尾；脚本用尽后返回正文。 */
function scriptedProvider(turns: Array<Call[] | 'text'>, onChat?: () => void): ProviderDef {
  let turn = 0;
  return {
    id: 'adversarial-provider',
    label: 'adversarial-provider',
    defaultModel: 'm',
    async *chat(_messages, _options): AsyncIterable<LLMChunk> {
      onChat?.();
      const script = turns[turn];
      turn += 1;
      if (Array.isArray(script)) {
        for (const call of script) {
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

interface ReadOptions {
  delayMs?: number;
  timeoutMs?: number;
  onStart?: (name: string) => void;
  onFinish?: (name: string) => void;
  onAbort?: (name: string) => void;
  fail?: string;
}

function readTool(name: string, opts: ReadOptions = {}): ToolDef {
  const delayMs = opts.delayMs ?? 20;
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    name,
    description: `read ${name}`,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler(args, ctx: ToolContext) {
      opts.onStart?.(name);
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          opts.onAbort?.(name);
          reject(new Error(`aborted:${name}`));
        };
        if (ctx.signal?.aborted) {
          onAbort();
          return;
        }
        const timer = setTimeout(() => {
          ctx.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, delayMs);
        ctx.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            onAbort();
          },
          { once: true },
        );
      });
      opts.onFinish?.(name);
      if (opts.fail) return { ok: false, error: opts.fail } as ToolResult;
      return { ok: true, data: { path: String((args as { path?: string }).path ?? ''), tool: name } };
    },
  };
}

function writeTool(name: string, onRun: () => void): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'write',
    outputSchema: {},
    name,
    description: 'write',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler() {
      onRun();
      return { ok: true, data: 'written' };
    },
  };
}

async function collectEvents(
  runner: AgentRunner,
  opts: Parameters<AgentRunner['run']>[0],
  onEvent?: (event: AgentEvent) => void,
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of runner.run(opts)) {
    events.push(event);
    onEvent?.(event);
  }
  return events;
}

test('混合批：只读并行，写与审批串行，审批通过后继续后续只读', async () => {
  const order: string[] = [];
  let active = 0;
  let maxActive = 0;
  let approvedSeen: boolean | undefined;
  const makeRead = (name: string, delayMs: number): ToolDef =>
    readTool(name, {
      delayMs,
      onStart: (tool) => {
        order.push(`${tool}:start`);
        active += 1;
        maxActive = Math.max(maxActive, active);
      },
      onFinish: (tool) => {
        active -= 1;
        order.push(`${tool}:end`);
      },
    });
  const approvalTool: ToolDef = {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'external',
    approval: true,
    outputSchema: {},
    name: 'approval_step',
    description: 'needs approval',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async handler(_args, ctx: ToolContext) {
      approvedSeen = ctx.approved;
      order.push('approval_step:run');
      return { ok: true, data: 'approved-run' };
    },
  };
  const runner = new AgentRunner(makeKernel(), makeBus());
  const events = await collectEvents(
    runner,
    {
      provider: scriptedProvider([
        [
          { id: 'call-a', name: 'read_a', args: { path: 'a' } },
          { id: 'call-b', name: 'read_b', args: { path: 'b' } },
          { id: 'call-w', name: 'write_mid', args: { path: 'w' } },
          { id: 'call-p', name: 'approval_step', args: { path: 'p' } },
          { id: 'call-c', name: 'read_c', args: { path: 'c' } },
        ],
        'text',
      ]),
      model: 'm',
      messages: [{ role: 'user', content: '混合批' }],
      traceId: 'mixed-batch',
      tools: [
        makeRead('read_a', 70),
        makeRead('read_b', 70),
        writeTool('write_mid', () => order.push('write_mid:run')),
        approvalTool,
        makeRead('read_c', 10),
      ],
    },
    (event) => {
      if (event.type === 'approval_required') {
        assert.equal(event.name, 'approval_step');
        assert.equal(runner.approveApproval(event.approvalId, true), true);
      }
    },
  );

  assert.equal(maxActive, 2, '两个只读工具应实际并行');
  const writeIndex = order.indexOf('write_mid:run');
  assert.ok(writeIndex > order.indexOf('read_a:end') && writeIndex > order.indexOf('read_b:end'), '写工具必须等只读批全部结束');
  const approvalIndex = order.indexOf('approval_step:run');
  assert.ok(approvalIndex > writeIndex, '审批工具应在写工具之后串行执行');
  assert.ok(order.indexOf('read_c:start') > approvalIndex, '审批后的只读工具应在审批完成之后才启动');
  assert.equal(approvedSeen, true, '审批通过应以 ctx.approved=true 执行');
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_result').map((event) => event.id),
    ['call-a', 'call-b', 'call-w', 'call-p', 'call-c'],
  );
  assert.deepEqual(
    order.filter((item) => item.endsWith(':start') || item === 'write_mid:run' || item === 'approval_step:run' || item === 'read_c:start'),
    ['read_a:start', 'read_b:start', 'write_mid:run', 'approval_step:run', 'read_c:start'],
  );
});

test('边界钩子：预检先于批内 handler 执行，拦截其中一项时后续按原始顺序回填', async () => {
  const timeline: string[] = [];
  const hookOrder: string[] = [];
  const handlerOrder: string[] = [];
  const checkpoints: string[][] = [];
  const bus = makeBus({
    onHook: (ctx) => {
      const name = ctx.tool?.name;
      if (!name) return;
      hookOrder.push(name);
      timeline.push(`hook:${name}`);
      if (name === 'read_blocked') {
        ctx.blocked = true;
        ctx.blockReason = '边界策略禁止读取';
      }
    },
  });
  const tools = [
    readTool('read_ok1', {
      delayMs: 25,
      onStart: (name) => {
        handlerOrder.push(name);
        timeline.push(`run:${name}`);
      },
    }),
    readTool('read_blocked', {
      delayMs: 25,
      onStart: (name) => {
        handlerOrder.push(name);
        timeline.push(`run:${name}`);
      },
    }),
    readTool('read_ok2', {
      delayMs: 10,
      onStart: (name) => {
        handlerOrder.push(name);
        timeline.push(`run:${name}`);
      },
    }),
    writeTool('write_last', () => {
      handlerOrder.push('write_last');
      timeline.push('run:write_last');
    }),
  ];
  const events = await collectEvents(new AgentRunner(makeKernel(), bus), {
    provider: scriptedProvider([
      [
        { id: 'call-1', name: 'read_ok1', args: { path: '1' } },
        { id: 'call-2', name: 'read_blocked', args: { path: '2' } },
        { id: 'call-3', name: 'read_ok2', args: { path: '3' } },
        { id: 'call-4', name: 'write_last', args: { path: '4' } },
      ],
      'text',
    ]),
    model: 'm',
    messages: [{ role: 'user', content: '边界钩子' }],
    traceId: 'hook-block',
    tools,
    onCheckpoint: (_turn, history) => {
      checkpoints.push(history.filter((message) => message.role === 'tool').map((message) => message.tool_call_id ?? ''));
    },
  });

  assert.deepEqual(hookOrder, ['read_ok1', 'read_blocked', 'read_ok2', 'write_last']);
  assert.deepEqual(handlerOrder, ['read_ok1', 'read_ok2', 'write_last'], '被拦截工具不得进入 handler');
  assert.ok(timeline.indexOf('hook:read_blocked') < timeline.indexOf('run:read_ok1'), '预检钩子必须先于批内任何 handler 执行');
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_result').map((event) => event.id),
    ['call-1', 'call-2', 'call-3', 'call-4'],
  );
  const blocked = events.find((event) => event.type === 'tool_result' && event.id === 'call-2');
  assert.ok(blocked && blocked.type === 'tool_result' && blocked.ok === false && /边界策略禁止读取/.test(blocked.summary));
  assert.deepEqual(checkpoints.at(-1), ['call-1', 'call-2', 'call-3', 'call-4'], '回填历史必须保持模型调用顺序');
});

test('批内取消：abort 中断并行只读，剩余写工具不再执行并抛出 TaskStoppedError', async () => {
  const controller = new AbortController();
  const started = new Set<string>();
  let resolveBoth!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    resolveBoth = resolve;
  });
  let writeRan = false;
  const aborted: string[] = [];
  const makeRead = (name: string): ToolDef =>
    readTool(name, {
      delayMs: 500,
      onStart: (tool) => {
        started.add(tool);
        if (started.size === 2) resolveBoth();
      },
      onAbort: (tool) => aborted.push(tool),
    });
  const runPromise = (async () => {
    const events: AgentEvent[] = [];
    for await (const event of new AgentRunner(makeKernel(), makeBus()).run({
      provider: scriptedProvider([
        [
          { id: 'call-a', name: 'read_a', args: { path: 'a' } },
          { id: 'call-b', name: 'read_b', args: { path: 'b' } },
          { id: 'call-w', name: 'write_next', args: { path: 'w' } },
        ],
        'text',
      ]),
      model: 'm',
      messages: [{ role: 'user', content: '取消' }],
      traceId: 'parallel-abort',
      signal: controller.signal,
      tools: [
        makeRead('read_a'),
        makeRead('read_b'),
        writeTool('write_next', () => {
          writeRan = true;
        }),
      ],
    })) {
      events.push(event);
    }
    return events;
  })();
  await bothStarted;
  controller.abort();
  await assert.rejects(runPromise, /已停止/);
  assert.deepEqual([...aborted].sort(), ['read_a', 'read_b']);
  assert.equal(writeRan, false, '取消后不得继续执行后续写工具');
});

test('读超时与慢读混合批：超时错误按原序回填，快读结果不受影响', async () => {
  const started: string[] = [];
  const slow = readTool('read_slow', {
    timeoutMs: 50,
    delayMs: 220,
    onStart: (name) => started.push(name),
  });
  const fast = readTool('read_fast', {
    timeoutMs: 2000,
    delayMs: 10,
    onStart: (name) => started.push(name),
  });
  const startedAt = Date.now();
  const events = await collectEvents(new AgentRunner(makeKernel(), makeBus()), {
    provider: scriptedProvider([
      [
        { id: 'call-slow', name: 'read_slow', args: { path: 'slow' } },
        { id: 'call-fast', name: 'read_fast', args: { path: 'fast' } },
      ],
      'text',
    ]),
    model: 'm',
    messages: [{ role: 'user', content: '超时' }],
    traceId: 'parallel-timeout',
    tools: [slow, fast],
  });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 190, `并行批不应等待慢工具跑完，实际 ${elapsed}ms`);
  assert.deepEqual(started.sort(), ['read_fast', 'read_slow'], '快慢只读应同时启动');
  const results = events.filter((event) => event.type === 'tool_result');
  assert.deepEqual(
    results.map((event) => event.id),
    ['call-slow', 'call-fast'],
  );
  assert.ok(results[0]?.type === 'tool_result' && results[0].ok === false && /超时|TIMEOUT|timeout/i.test(results[0].summary));
  assert.ok(results[1]?.type === 'tool_result' && results[1].ok === true);
  await new Promise((resolve) => setTimeout(resolve, 230));
});

test('账本、统计与事件顺序：并行结果先完成也按调用顺序收敛，失败计数准确', async () => {
  const journalStarts: { id: string; name: string }[] = [];
  const journalFinishes: { id: string; name: string; ok: boolean }[] = [];
  const journal: ToolExecutionJournal = {
    start(id, name) {
      journalStarts.push({ id, name });
    },
    finish(id, result) {
      const startedItem = journalStarts.find((item) => item.id === id);
      journalFinishes.push({ id, name: startedItem?.name ?? '', ok: !!result.ok });
    },
    read: () => undefined,
    latest: () => undefined,
    alias: () => {},
    recent: () => [],
  };
  const checkpoints: Array<{ toolResults: { name: string; ok: boolean }[] }> = [];
  const tools = [
    readTool('read_alpha', { delayMs: 80 }),
    readTool('read_beta', { delayMs: 20, fail: 'boom' }),
    readTool('read_gamma', { delayMs: 40 }),
  ];
  const events = await collectEvents(new AgentRunner(makeKernel(), makeBus()), {
    provider: scriptedProvider([
      [
        { id: 'call-a', name: 'read_alpha', args: { path: 'a' } },
        { id: 'call-b', name: 'read_beta', args: { path: 'b' } },
        { id: 'call-c', name: 'read_gamma', args: { path: 'c' } },
      ],
      'text',
    ]),
    model: 'm',
    messages: [{ role: 'user', content: '账本' }],
    traceId: 'parallel-ledger',
    tools,
    toolJournal: journal,
    onCheckpoint: (_turn, _history, evidence) => {
      checkpoints.push({ toolResults: (evidence?.toolResults ?? []).map((item) => ({ name: item.name, ok: item.ok })) });
    },
  });

  const expectedNames = ['read_alpha', 'read_beta', 'read_gamma'];
  assert.deepEqual(
    journalStarts.map((item) => item.name),
    expectedNames,
  );
  assert.deepEqual(
    journalFinishes.map((item) => item.name),
    expectedNames,
    '账本完成顺序应与调用顺序一致',
  );
  assert.deepEqual(
    journalFinishes.map((item) => item.id),
    journalStarts.map((item) => item.id),
  );
  assert.deepEqual(
    journalFinishes.map((item) => item.ok),
    [true, false, true],
  );
  assert.deepEqual(checkpoints.at(-1)?.toolResults, [
    { name: 'read_alpha', ok: true },
    { name: 'read_beta', ok: false },
    { name: 'read_gamma', ok: true },
  ]);
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_start').map((event) => event.name),
    expectedNames,
  );
  assert.deepEqual(
    events.filter((event) => event.type === 'tool_result').map((event) => event.id),
    ['call-a', 'call-b', 'call-c'],
  );
});

test('步数预算耗尽：并行批只消耗一轮，最后一轮禁用工具；收尾轮无正文只做一次有界恢复', async () => {
  const ran: string[] = [];
  const chatToolsSnapshot: number[] = [];
  const provider: ProviderDef = {
    id: 'budget-provider',
    label: 'budget-provider',
    defaultModel: 'm',
    async *chat(_messages, options): AsyncIterable<LLMChunk> {
      chatToolsSnapshot.push(options?.tools?.length ?? -1);
      if (chatToolsSnapshot.length === 1) {
        yield { type: 'tool_call', toolCall: { id: 'c1', type: 'function', function: { name: 'read_1', arguments: '{"path":"1"}' } } };
        yield { type: 'tool_call', toolCall: { id: 'c2', type: 'function', function: { name: 'read_2', arguments: '{"path":"2"}' } } };
      } else {
        yield { type: 'tool_call', toolCall: { id: 'c3', type: 'function', function: { name: 'read_3', arguments: '{"path":"3"}' } } };
      }
      yield { type: 'done' };
    },
  };
  const tools = [
    readTool('read_1', { delayMs: 15, onStart: (name) => ran.push(name) }),
    readTool('read_2', { delayMs: 15, onStart: (name) => ran.push(name) }),
    readTool('read_3', { delayMs: 15, onStart: (name) => ran.push(name) }),
  ];
  const events = await collectEvents(new AgentRunner(makeKernel(), makeBus()), {
    provider,
    model: 'm',
    messages: [{ role: 'user', content: '预算' }],
    traceId: 'parallel-budget',
    maxTurns: 2,
    tools,
  });
  assert.deepEqual(ran.sort(), ['read_1', 'read_2', 'read_3'], '原预算末轮禁工具；只有一次有界恢复轮可执行工具并重新落盘');
  assert.deepEqual(
    chatToolsSnapshot.map((n) => n > 0),
    [true, false, true, false],
    '工具目录：开 → 末轮关 → 恢复轮开 → 收尾轮再关',
  );
  const error = events.find((event) => event.type === 'error');
  assert.ok(error && error.type === 'error' && /最后一轮已禁用工具/.test(error.error));
});

test('并发上限：单轮 6 个只读工具分两批执行，同时运行不超过 MAX_PARALLEL_READ_TOOLS', async () => {
  let active = 0;
  let maxActive = 0;
  const completed: string[] = [];
  const calls: Call[] = [];
  const tools: ToolDef[] = [];
  for (let index = 1; index <= 6; index += 1) {
    const name = `read_${index}`;
    calls.push({ id: `call-${index}`, name, args: { path: String(index) } });
    tools.push(
      readTool(name, {
        delayMs: 30,
        onStart: () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
        },
        onFinish: (tool) => {
          active -= 1;
          completed.push(tool);
        },
      }),
    );
  }
  await collectEvents(new AgentRunner(makeKernel(), makeBus()), {
    provider: scriptedProvider([calls, 'text']),
    model: 'm',
    messages: [{ role: 'user', content: '并发上限' }],
    traceId: 'parallel-cap',
    tools,
  });
  assert.ok(maxActive <= 4, `并行度不应超过 4，实际 ${maxActive}`);
  assert.equal(maxActive, 4, '6 个只读工具应跑满 4 路并发');
  assert.deepEqual(completed.sort(), ['read_1', 'read_2', 'read_3', 'read_4', 'read_5', 'read_6']);
});
