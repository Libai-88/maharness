import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EventBusLike, KernelLike, LLMChunk, ProviderDef, ToolDef, ToolContext } from '../../../kernel/types';
import { ToolExecutor } from '../tool-executor';
import { ToolLoopBreaker } from '../repeat-breaker';
import { AgentRunner } from '../agent';
import { resolveTurnOutputBudget } from '../output-budget';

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

function makeKernel(): KernelLike {
  const config = new Map<string, unknown>([
    ['agent.toolTimeoutMs', 5000],
    ['sandboxRoot', process.cwd()],
  ]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    budget: { recordTask: () => {} } as unknown as KernelLike['budget'],
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: { startStep: () => ({ id: 's', finish: () => {}, fail: () => {}, cancel: () => {} }) } as unknown as KernelLike['trace'],
    cache: {
      l1Enabled: false,
      recordPrefixRepeat: () => {},
      recordProviderCacheHit: () => {},
      recordSavedCost: () => {},
    } as unknown as KernelLike['cache'],
    plugins: { capabilities: (): [] => [] } as unknown as KernelLike['plugins'],
  };
}

function toolCtx(extra: Partial<ToolContext> = {}): ToolContext {
  return {
    sandboxRoot: process.cwd(),
    turn: 1,
    approved: true,
    trace: { startStep: () => ({ id: 's', finish: () => {}, fail: () => {}, cancel: () => {} }) } as unknown as ToolContext['trace'],
    traceId: 't',
    ...extra,
  } as ToolContext;
}

const writeTool = (timeoutMs: number, handler: (args: unknown, ctx: ToolContext) => Promise<unknown>): ToolDef => ({
  name: 'write_fixture',
  version: '1.0.0',
  permissions: [],
  sideEffect: 'write',
  description: 'fixture',
  parameters: { type: 'object' },
  outputSchema: {},
  timeoutMs,
  async handler(args: unknown, ctx: ToolContext) {
    return (await handler(args, ctx)) as never;
  },
});

describe('Wave 6.7 工具超时不杀 run 与副作用未知熔断收窄', () => {
  test('非只读工具外层看门狗超时返回 TOOL_TIMEOUT 而非 TOOL_INTERRUPTED，且不触发 loop breaker 终止 run', async () => {
    const tool = writeTool(
      60,
      () => new Promise(() => {}), // 永不自行结束，由外层看门狗超时打断
    );
    const result = await new ToolExecutor({
      tool,
      args: {},
      context: toolCtx(),
      timeoutMs: 60,
      policyApproved: true,
    }).invoke(true);
    assert.equal(result.ok, false);
    assert.equal(result.failure?.code, 'TOOL_TIMEOUT');
    assert.equal(result.failure?.outcome, 'unknown');
    assert.match(result.error ?? '', /只读/);
    assert.match(result.error ?? '', /command_start/);
    // 核心回归断言：超时 outcome='unknown' 不再被 loop breaker 当成致命状态杀掉整个 run
    assert.equal(new ToolLoopBreaker(3).shouldStop(result), false);
  });

  test('外部用户取消仍保持 TOOL_INTERRUPTED，不被误判为工具超时', async () => {
    const ac = new AbortController();
    const tool = writeTool(5000, (_args, ctx) => {
      return new Promise((_, reject) => {
        ctx.signal?.addEventListener('abort', () => reject(new Error('请求被中止')), { once: true });
      });
    });
    setTimeout(() => ac.abort(), 30);
    const result = await new ToolExecutor({
      tool,
      args: {},
      context: toolCtx({ signal: ac.signal }),
      timeoutMs: 5000,
      policyApproved: true,
    }).invoke(true);
    assert.equal(result.ok, false);
    assert.equal(result.failure?.code, 'TOOL_INTERRUPTED');
  });

  test('loop breaker 仅对 EFFECT_OUTCOME_UNKNOWN 终止，普通 outcome=unknown 回喂自查继续', () => {
    const breaker = new ToolLoopBreaker(3);
    assert.equal(breaker.shouldStop({ ok: false, failure: { code: 'TOOL_EXECUTION', outcome: 'unknown' } }), false);
    assert.equal(breaker.shouldStop({ ok: false, failure: { code: 'COMMAND_EXECUTION', outcome: 'unknown' } }), false);
    assert.equal(breaker.shouldStop({ ok: false, failure: { code: 'EFFECT_OUTCOME_UNKNOWN', outcome: 'unknown' } }), true);
    // 外部远程副作用结果未知仍保守停止防外部重复提交；本地工作区副作用（如 pytest 超时）不停止
    assert.equal(breaker.shouldStop({ ok: false, failure: { code: 'TOOL_TIMEOUT', outcome: 'unknown' } }, true), true);
    assert.equal(breaker.shouldStop({ ok: false, failure: { code: 'TOOL_TIMEOUT', outcome: 'unknown' } }, false), false);
  });

  test('普通工具非超时异常不再杀 run，Agent 主循环收到工具错误后继续下一轮输出', async () => {
    let calls = 0;
    const provider: ProviderDef = {
      id: 'tool-error-recover',
      label: 'test',
      defaultModel: 'm',
      async *chat() {
        calls++;
        if (calls === 1) {
          yield { type: 'tool_call', toolCall: { id: 'c1', type: 'function', function: { name: 'flaky_write', arguments: '{}' } } };
          yield { type: 'done', reason: 'tool_calls' };
        } else {
          yield { type: 'delta', text: '已检查状态并给出结论' };
          yield { type: 'done', reason: 'stop' };
        }
      },
    };
    const tool: ToolDef = {
      name: 'flaky_write',
      version: '1.0.0',
      permissions: [],
      sideEffect: 'write',
      description: 'throws',
      parameters: { type: 'object' },
      outputSchema: {},
      async handler() {
        throw new Error('底层写入连接异常');
      },
    };
    const events = [];
    for await (const ev of new AgentRunner(makeKernel(), bus).run({
      provider,
      model: 'm',
      traceId: 't-err',
      messages: [{ role: 'user', content: 'go' }],
      maxTurns: 5,
      tools: [tool],
      sandboxRoot: process.cwd(),
    }))
      events.push(ev);
    assert.equal(
      events.some((e) => e.type === 'error'),
      false,
    );
    assert.ok(events.some((e) => e.type === 'assistant_done' && (e as { content?: string }).content?.includes('已检查状态')));
  });
});

describe('Wave 6.7 输出预算与思考截断恢复', () => {
  test('resolveTurnOutputBudget 尊重调用方 maxTokens、模型物理上限与窗口容量封顶', () => {
    const unknownProvider: ProviderDef = { id: 'openai', label: 'test', defaultModel: 'group/never-stuck', models: [], async *chat() {} };
    assert.equal(resolveTurnOutputBudget(unknownProvider, 'group/never-stuck', 120000, 16384).limit, 16384);
    const knownProvider: ProviderDef = {
      id: 'openai',
      label: 'test',
      defaultModel: 'm',
      async *chat() {},
      models: [
        {
          modelId: 'm',
          contextWindow: 120000,
          maxOutput: 8192,
          priceIn: 1,
          priceOut: 2,
          source: 'configured',
          vision: false,
          tools: true,
          reasoning: false,
          enabled: true,
        },
      ],
    };
    assert.equal(resolveTurnOutputBudget(knownProvider, 'm', 120000, 16384).limit, 8192);
    assert.equal(resolveTurnOutputBudget(unknownProvider, 'group/never-stuck', 120000, 16384, 32768).limit, 32768);
    assert.equal(resolveTurnOutputBudget(unknownProvider, 'group/never-stuck', 20000, 16384, 32768).limit, 10000);
  });

  test('纯思考触顶 maxTokens 两次空输出后第三次恢复产出，不触发 OUTPUT_TRUNCATED，且预算逐次提升', async () => {
    const seenMaxTokens: number[] = [];
    let calls = 0;
    const provider: ProviderDef = {
      id: 'reasoning-truncate-recover',
      label: 'test',
      defaultModel: 'm',
      async *chat(_msgs, opts) {
        calls++;
        seenMaxTokens.push(opts?.maxTokens ?? -1);
        if (calls <= 2) {
          yield { type: 'reasoning', text: '长思考链...'.repeat(50) };
          yield { type: 'done', reason: 'length' };
        } else {
          yield { type: 'delta', text: '直接修改完成' };
          yield { type: 'done', reason: 'stop' };
        }
      },
    };
    const events = [];
    for await (const ev of new AgentRunner(makeKernel(), bus).run({
      provider,
      model: 'm',
      traceId: 'think-recover',
      messages: [{ role: 'user', content: 'fix bug' }],
      maxTurns: 6,
      tools: [],
      maxTokens: 4096,
      contextWindow: 120000,
    }))
      events.push(ev);
    assert.equal(calls, 3);
    assert.equal(
      events.some((e) => e.type === 'error'),
      false,
    );
    assert.equal(seenMaxTokens[0], 4096);
    assert.ok(seenMaxTokens[1] >= seenMaxTokens[0] * 2, `第 2 次 maxTokens 应提升，实测 ${JSON.stringify(seenMaxTokens)}`);
    assert.ok(events.some((e) => e.type === 'assistant_done' && (e as { content?: string }).content?.includes('直接修改完成')));
  });

  test('fetch failed 传输断连在同一线路最多 3 次尝试后恢复（区别于 HTTP 5xx 严格 2 次）', async () => {
    let calls = 0;
    const provider: ProviderDef = {
      id: 'fetch-failed-retry',
      label: 'test',
      defaultModel: 'm',
      async *chat() {
        calls++;
        if (calls < 3) throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } });
        yield { type: 'delta', text: '网络恢复成功' };
        yield { type: 'done', reason: 'stop' };
      },
    };
    const events = [];
    for await (const ev of new AgentRunner(makeKernel(), bus).run({
      provider,
      model: 'm',
      traceId: 'fetch-retry',
      messages: [{ role: 'user', content: 'go' }],
      maxTurns: 3,
      tools: [],
    }))
      events.push(ev);
    assert.equal(calls, 3);
    assert.ok(events.some((e) => e.type === 'assistant_done'));
  });

  test('持续空思考触顶最多恢复 2 次后仍以 OUTPUT_TRUNCATED 有界终止（不无限循环）', async () => {
    let calls = 0;
    const provider: ProviderDef = {
      id: 'reasoning-stuck',
      label: 'test',
      defaultModel: 'm',
      async *chat(): AsyncIterable<LLMChunk> {
        calls++;
        yield { type: 'reasoning', text: 'thinking' };
        yield { type: 'done', reason: 'length' };
      },
    };
    const events = [];
    for await (const ev of new AgentRunner(makeKernel(), bus).run({
      provider,
      model: 'm',
      traceId: 'think-stuck',
      messages: [{ role: 'user', content: 'think' }],
      maxTurns: 10,
      tools: [],
      maxTokens: 4096,
      contextWindow: 120000,
    }))
      events.push(ev);
    assert.equal(calls, 3);
    assert.ok(events.some((e) => e.type === 'error' && (e as { code?: string }).code === 'OUTPUT_TRUNCATED'));
  });
});
