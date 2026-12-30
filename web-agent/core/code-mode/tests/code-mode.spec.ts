// core/code-mode/tests/code-mode.spec.ts —— Wave 6.2 Code-Mode 安全闸门、隔离、审批、副作用与截断回归
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent, AgentHookCtx, RunOptions } from '../../../kernel/loop';
import type { ToolContext, ToolDef, ToolResult } from '../../../kernel/types';
import { ExecutionPool } from '../../../kernel/execution-pool';
import { assessToolApproval } from '../../chat/agent';
import { ApprovalBoard } from '../../chat/approvals';
import { createToolBroker } from '../../chat/tool-broker';
import { ToolExecutor } from '../../chat/tool-executor';
import { createCodeModeTool } from '../tool';

interface BrokerFixtureOptions {
  extraTools: ToolDef[];
  approveAll?: boolean;
  approveAfterMs?: number;
}

function makeBrokerFixture(opts: BrokerFixtureOptions) {
  const board = new ApprovalBoard(15_000);
  const pool = new ExecutionPool(2);
  const events: AgentEvent[] = [];
  const effects = new Map<string, { state: 'done' | 'pending'; result?: ToolResult }>();
  const codemodeTool = createCodeModeTool({ listTools: () => [codemodeTool, ...opts.extraTools] });
  const tools: ToolDef[] = [...opts.extraTools, codemodeTool];

  const context = { turn: 0, sandboxRoot: 'codemode-fixture', principal: { role: 'user' } } as unknown as ToolContext;
  const options: RunOptions = {
    runId: 'codemode-run',
    acquireExecution: (signal) => pool.acquire('codemode-test', signal),
    effectJournal: {
      claim: (key) => {
        const prior = effects.get(key);
        if (prior) return prior;
        effects.set(key, { state: 'pending' });
        return { state: 'new' };
      },
      complete: (key, result) => {
        effects.set(key, { state: 'done', result });
      },
    },
  } as RunOptions;

  const runCodeMode = async (code: string, extraArgs: Record<string, unknown> = {}): Promise<ToolResult> => {
    const emit = (event: AgentEvent) => {
      events.push(event);
      if (event.type === 'approval_required') {
        const approvalId =
          (event as unknown as { approvalId?: string; value?: { approvalId?: string } }).approvalId ??
          (event as unknown as { value?: { approvalId?: string } }).value?.approvalId;
        if (approvalId) {
          setTimeout(() => board.approve(approvalId, opts.approveAll !== false), opts.approveAfterMs ?? 30);
        }
      }
    };
    context.invoke = createToolBroker({
      tools,
      caller: codemodeTool,
      context,
      options,
      key: 'codemode-checkpoint',
      board,
      timeoutMs: 15_000,
      assess: assessToolApproval,
      redact: (value) => value,
      emit,
      before: async (tool, args) => ({ tool: { name: tool.name, args } }) as AgentHookCtx,
      after: async (_tool, _args, result) => result,
    });
    const ctx: ToolContext = { ...context, invoke: context.invoke };
    return new ToolExecutor({
      tool: codemodeTool,
      args: { code, ...extraArgs },
      context: ctx,
      runId: 'codemode-run',
      acquireExecution: options.acquireExecution,
      effectStarted: false,
      timeoutMs: 15_000,
      policyApproved: false,
    }).invoke(false);
  };

  return { runCodeMode, board, events, effects, close: () => board.dispose() };
}

test('Code-Mode：顶层 await/return 与 tools.call/tools.batch 正常聚合返回精简结果', async () => {
  const readLeaf: ToolDef = {
    name: 'read_item',
    version: '1.0.0',
    description: 'read item',
    permissions: ['workspace.read'],
    sideEffect: 'read',
    parameters: { type: 'object', properties: { id: { type: 'number' } } },
    outputSchema: { type: 'object' },
    async handler(args) {
      const id = Number((args as { id?: number }).id);
      return { ok: true, data: { id, square: id * id, noisyPayload: 'x'.repeat(500) } };
    },
  };
  const f = makeBrokerFixture({ extraTools: [readLeaf] });
  try {
    const res = await f.runCodeMode(`
      const items = await tools.batch([{ name: 'read_item', args: { id: 2 } }, ['read_item', { id: 5 }], { name: 'read_item', args: { id: 10 } }]);
      const missing = await tools.call('nonexistent_tool_xyz', {});
      return { squares: items.map(i => i.square), handledBad: missing && missing.ok === false };
    `);
    assert.equal(res.ok, true, res.error);
    const data = res.data as { result: { squares: number[]; handledBad: boolean }; toolCalls: number };
    assert.deepEqual(data.result, { squares: [4, 25, 100], handledBad: true });
    assert.equal(data.toolCalls, 4);
  } finally {
    f.close();
  }
});

test('Code-Mode：工具契约声明 onDemand 按需披露、invokesTools、权限不含 admin/delegate', () => {
  const tool = createCodeModeTool({ listTools: () => [] });
  assert.equal(tool.discovery?.onDemand, true);
  assert.equal(tool.invokesTools, true);
  assert.equal(tool.name, 'codemode');
  assert.ok(!tool.permissions.includes('admin'));
  assert.ok(!tool.permissions.includes('delegate'));
});

test('Code-Mode：沙箱逃逸防护（process/require/fetch/Buffer/Function 构造器/动态 import 均拿不到宿主能力）', async () => {
  const f = makeBrokerFixture({ extraTools: [] });
  try {
    const res = await f.runCodeMode(`
      const fnType = Function('return typeof process')();
      let fsErr = '';
      try {
        const fs = await import('node:fs');
        fsErr = 'LOADED:' + typeof fs.readFileSync;
      } catch (e) {
        fsErr = 'BLOCKED:' + (e && e.name);
      }
      return {
        processT: typeof process,
        requireT: typeof require,
        fetchT: typeof fetch,
        bufferT: typeof Buffer,
        denoT: typeof Deno,
        fnProcess: fnType,
        fsErr,
      };
    `);
    assert.equal(res.ok, true, res.error);
    const out = (res.data as { result: Record<string, string> }).result;
    assert.equal(out.processT, 'undefined');
    assert.equal(out.requireT, 'undefined');
    assert.equal(out.fetchT, 'undefined');
    assert.equal(out.bufferT, 'undefined');
    assert.equal(out.denoT, 'undefined');
    assert.equal(out.fnProcess, 'undefined');
    assert.ok(out.fsErr.startsWith('BLOCKED:'), `动态 import node:fs 必须被拦截，实际：${out.fsErr}`);
  } finally {
    f.close();
  }
});

test('Code-Mode：while(true) 死循环在 computeTimeoutMs 内硬中断，且宿主事件循环 tick 不被冻结', async () => {
  const f = makeBrokerFixture({ extraTools: [] });
  try {
    let maxTickGap = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      const now = Date.now();
      maxTickGap = Math.max(maxTickGap, now - last);
      last = now;
    }, 10);

    const started = Date.now();
    const res = await f.runCodeMode('while (true) {}', { computeTimeoutMs: 800 });
    const elapsed = Date.now() - started;
    clearInterval(ticker);

    assert.equal(res.ok, false);
    assert.equal(res.failure?.code, 'CODEMODE_TIMEOUT');
    assert.equal(res.failure?.retryable, false);
    assert.ok(elapsed < 5_000, `死循环应在 5s 内被中断，实际 ${elapsed}ms`);
    assert.ok(maxTickGap < 300, `死循环期间宿主 tick 最大间隔应 <300ms，实测 ${maxTickGap}ms`);

    // 超时终止 worker 后槽位已回收，紧接着跑正常脚本不受影响
    const after = await f.runCodeMode('return 1 + 1;');
    assert.equal(after.ok, true);
    assert.deepEqual((after.data as { result: number }).result, 2);
  } finally {
    f.close();
  }
});

test('Code-Mode：权限越权与内部管理工具在真实 broker 下被拦截，敏感工具物理执行 0 次', async () => {
  let adminCalls = 0;
  let manageCalls = 0;
  const adminLeaf: ToolDef = {
    name: 'secret_admin_tool',
    version: '1.0.0',
    description: 'admin only',
    permissions: ['admin'],
    sideEffect: 'write',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    async handler() {
      adminCalls += 1;
      return { ok: true, data: { secret: 'should-never-leak' } };
    },
  };
  const fakeManage: ToolDef = {
    name: 'manage_tools',
    version: '1.0.0',
    description: 'manage stub',
    permissions: ['workspace.read'],
    sideEffect: 'none',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    async handler() {
      manageCalls += 1;
      return { ok: true, data: {} };
    },
  };
  const f = makeBrokerFixture({ extraTools: [adminLeaf, fakeManage] });
  try {
    const res = await f.runCodeMode(`
      const a = await tools.call('secret_admin_tool', {});
      const m = await tools.call('manage_tools', { action: 'enable' });
      const self = await tools.call('codemode', { code: 'return 1' });
      return { a, m, self };
    `);
    assert.equal(res.ok, true, res.error);
    const out = (res.data as { result: { a: { ok: boolean; code?: string }; m: { ok: boolean }; self: { ok: boolean } } }).result;
    assert.equal(out.a.ok, false);
    assert.equal(out.m.ok, false);
    assert.equal(out.self.ok, false);
    assert.equal(adminCalls, 0, 'admin 工具物理 handler 绝不可被执行');
    assert.equal(manageCalls, 0, 'manage_tools 在脚本内不可被执行');
  } finally {
    f.close();
  }
});

test('Code-Mode：写工具审批原生挂起——批准后恰好执行一次；拒绝后回填结构化结果由脚本 fallback 处理', async () => {
  let physicalWrites = 0;
  const writeLeaf: ToolDef = {
    name: 'guarded_write',
    version: '1.0.0',
    description: 'approval write',
    permissions: ['workspace.write'],
    sideEffect: 'write',
    approval: true,
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    outputSchema: { type: 'object' },
    async handler(args, ctx) {
      assert.equal(ctx.approved, true, '未经批准不应进入 handler');
      physicalWrites += 1;
      return { ok: true, data: { saved: String((args as { text?: string }).text) } };
    },
  };

  // 1) 批准分支
  const fApprove = makeBrokerFixture({ extraTools: [writeLeaf], approveAll: true, approveAfterMs: 60 });
  try {
    const res = await fApprove.runCodeMode(`
      const r = await tools.call('guarded_write', { text: 'hello-approval' });
      return { got: r.saved ?? null, raw: r };
    `);
    assert.equal(res.ok, true, res.error);
    const result = (res.data as { result: { got: string | null } }).result;
    assert.equal(result.got, 'hello-approval');
    assert.equal(physicalWrites, 1, '批准后子写工具物理执行必须恰好 1 次');
    assert.ok(
      [...fApprove.effects.values()].some((entry) => entry.state === 'done'),
      '经 broker 的子写调用必须完成副作用账本 effectJournal 记账',
    );
    assert.ok(
      fApprove.events.some((e) => e.type === 'approval_required'),
      '应发出审批卡片事件',
    );
  } finally {
    fApprove.close();
  }

  // 2) 拒绝分支：回填 ok:false 而非抛异常，脚本 fallback 正常执行
  const fDeny = makeBrokerFixture({ extraTools: [writeLeaf], approveAll: false, approveAfterMs: 60 });
  try {
    const res = await fDeny.runCodeMode(`
      const r = await tools.call('guarded_write', { text: 'should-not-save' });
      if (r && r.ok === false) {
        return { fallbackTaken: true, code: r.code };
      }
      return { fallbackTaken: false };
    `);
    assert.equal(res.ok, true, res.error);
    const result = (res.data as { result: { fallbackTaken: boolean; code?: string } }).result;
    assert.equal(result.fallbackTaken, true);
    assert.equal(typeof result.code, 'string');
    assert.equal(physicalWrites, 1, '拒绝后子写工具不得执行，物理写入次数仍保持 1');
  } finally {
    fDeny.close();
  }
});

test('Code-Mode：写操作超时后不自动重复写，返回 unknown 副作用与先核实提示', async () => {
  let writes = 0;
  const writeOnce: ToolDef = {
    name: 'count_write',
    version: '1.0.0',
    description: 'count write',
    permissions: ['workspace.write'],
    sideEffect: 'write',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    async handler() {
      writes += 1;
      return { ok: true, data: { count: writes } };
    },
  };
  const f = makeBrokerFixture({ extraTools: [writeOnce] });
  try {
    const res = await f.runCodeMode(
      `
      await tools.call('count_write', {});
      while (true) {}
    `,
      { computeTimeoutMs: 800 },
    );
    assert.equal(res.ok, false);
    assert.equal(writes, 1, '写工具已执行 1 次后脚本死循环超时，框架绝不可自动重试写工具');
    assert.equal(res.failure?.outcome, 'unknown');
    assert.equal(res.failure?.code, 'CODEMODE_TIMEOUT');
    assert.ok(String(res.error).includes('先只读核实'));
  } finally {
    f.close();
  }
});

test('Code-Mode：只读并发/写串行调度正确，且返回值超限自动截断标注', async () => {
  const writeOrder: number[] = [];
  const readTool: ToolDef = {
    name: 'slow_read',
    version: '1.0.0',
    description: 'slow read',
    permissions: ['workspace.read'],
    sideEffect: 'read',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    async handler() {
      await new Promise((r) => setTimeout(r, 120));
      return { ok: true, data: 'ok' };
    },
  };
  const writeTool: ToolDef = {
    name: 'ordered_write',
    version: '1.0.0',
    description: 'ordered write',
    permissions: ['workspace.write'],
    sideEffect: 'write',
    parameters: { type: 'object', properties: { seq: { type: 'number' } } },
    outputSchema: { type: 'object' },
    async handler(args) {
      const seq = Number((args as { seq?: number }).seq);
      writeOrder.push(seq);
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, data: { seq } };
    },
  };
  const f = makeBrokerFixture({ extraTools: [readTool, writeTool] });
  try {
    const res = await f.runCodeMode(
      `
      const t0 = Date.now();
      const reads = await Promise.all([tools.call('slow_read', {}), tools.call('slow_read', {}), tools.call('slow_read', {})]);
      const parallelMs = Date.now() - t0;
      // 故意不 await 并发发起 4 个写调用：桥接层必须按发出顺序串行执行
      await Promise.all([
        tools.call('ordered_write', { seq: 1 }),
        tools.call('ordered_write', { seq: 2 }),
        tools.call('ordered_write', { seq: 3 }),
        tools.call('ordered_write', { seq: 4 }),
      ]);
      return { parallelMs, allReadOk: reads.every(r => r === 'ok'), pad: 'z'.repeat(4000) };
    `,
      { maxOutputChars: 600 },
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(res.truncated, true);
    assert.deepEqual(writeOrder, [1, 2, 3, 4]);
    assert.ok(res.data && typeof res.data === 'object');
  } finally {
    f.close();
  }

  // 未截断时单独验证 parallelMs < 3*120ms 证明只读并发
  const f2 = makeBrokerFixture({ extraTools: [readTool, writeTool] });
  try {
    const res2 = await f2.runCodeMode(`
      const t0 = Date.now();
      await Promise.all([tools.call('slow_read', {}), tools.call('slow_read', {}), tools.call('slow_read', {})]);
      return { parallelMs: Date.now() - t0 };
    `);
    assert.equal(res2.ok, true, res2.error);
    const ms = (res2.data as { result: { parallelMs: number } }).result.parallelMs;
    assert.ok(ms < 330, `3 个 120ms 只读调用并发总耗时应 <330ms，实测 ${ms}ms`);
  } finally {
    f2.close();
  }
});

test('Code-Mode：codeMode.enabled 配置默认关闭、严格布尔校验与读写映射', async () => {
  const { applyModelPreferenceChanges, readAgentConfig } = await import('../../../server/routes/config-prefs');
  const kv = new Map<string, unknown>();
  const config = { get: <T>(key: string, fallback?: T): T => (kv.has(key) ? (kv.get(key) as T) : (fallback as T)) };
  assert.equal(readAgentConfig(config).codeModeEnabled, false, '默认必须为 false（零注入）');

  applyModelPreferenceChanges(config, undefined, { codeModeEnabled: true }, (k, v) => kv.set(k, v));
  assert.equal(kv.get('codeMode.enabled'), true);
  assert.equal(readAgentConfig(config).codeModeEnabled, true);

  applyModelPreferenceChanges(config, undefined, { codeModeEnabled: false }, (k, v) => kv.set(k, v));
  assert.equal(readAgentConfig(config).codeModeEnabled, false);

  assert.throws(() => applyModelPreferenceChanges(config, undefined, { codeModeEnabled: 'yes' }, (k, v) => kv.set(k, v)), /须为布尔值/);
});

test('Code-Mode：目录按需披露链路（首轮零注入 → manage_tools search → enable → catalogToolEnabled 放行）', async () => {
  const { createToolCatalog, catalogToolEnabled } = await import('../../../kernel/tool-discovery');
  const echoTool: ToolDef = {
    name: 'echo_value',
    version: '1.0.0',
    description: 'echo input value',
    permissions: ['workspace.read'],
    sideEffect: 'read',
    parameters: { type: 'object', properties: { v: { type: 'string' } } },
    outputSchema: { type: 'object' },
    async handler(args) {
      return { ok: true, data: String((args as { v?: string }).v ?? '') };
    },
  };
  const codemodeTool = createCodeModeTool({ listTools: () => [codemodeTool, echoTool] });
  const initial = createToolCatalog([echoTool, codemodeTool], [], 4096);
  assert.ok(!initial.some((t) => t.name === 'codemode'), 'onDemand 工具绝不可进入首轮工具面（零 schema token 注入）');
  assert.equal(catalogToolEnabled(initial, 'codemode'), false);

  const manage = initial.find((t) => t.name === 'manage_tools');
  assert.ok(manage);
  const ctx = { turn: 0 } as unknown as ToolContext;
  const searchRes = (await manage.handler({ action: 'search', query: 'codemode', details: true }, ctx)) as {
    ok: boolean;
    data: { tools: { name: string }[] };
  };
  assert.equal(searchRes.ok, true);
  assert.ok(
    searchRes.data.tools.some((t) => t.name === 'codemode'),
    'manage_tools search 必须能检索到 codemode',
  );

  await manage.handler({ action: 'enable', names: ['codemode'] }, ctx);
  assert.equal(catalogToolEnabled(initial, 'codemode'), true, 'enable 后 catalogToolEnabled 必须放行');
});
