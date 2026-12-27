import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assessApprovalGate, resolveMcpToolPolicy } from '../security';
import { planMcpTools, wrapMcpTool } from '../tool-adapter';
import type { ServerCfg } from '../protocol';
import { McpRuntime } from '../runtime';

const MCP_FIXTURE = [
  'let cancelled=false;',
  "const readline=require('node:readline');",
  'const rl=readline.createInterface({input:process.stdin});',
  "rl.on('line',line=>{ const m=JSON.parse(line);",
  "if(m.method==='initialize') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2026-07-28'}})+'\\n');",
  "else if(m.method==='tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'alpha',description:'A',annotations:{readOnlyHint:true}},{name:'beta',description:'B'},{name:'gamma',description:'C'}]}})+'\\n');",
  "else if(m.method==='tools/call') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:'called:'+m.params.name}]}})+'\\n');",
  '});',
].join('');

function fakeContext(servers: Record<string, ServerCfg>) {
  const registered = new Map<string, any>();
  const config = new Map<string, unknown>([
    ['mcp.servers', servers],
    ['sandboxRoot', process.cwd()],
  ]);
  let dispose: (() => void) | undefined;
  const ctx = {
    config: { get: <T>(key: string, fallback?: T): T => (config.has(key) ? (config.get(key) as T) : (fallback as T)) },
    register(value: any) {
      const name = value.kind === 'tool' ? value.tool.name : value.kind;
      registered.set(name, value.kind === 'tool' ? value.tool : value);
      return () => registered.delete(name);
    },
    effect(_init: () => void, cleanup: () => () => void) {
      dispose = cleanup();
    },
    logger: { info() {} },
    provide() {},
    storage: { read: () => undefined, write() {}, remove() {} },
    secrets: { available: () => false, encrypt: (x: string) => x, decrypt: (x: string) => x },
    paths: { root: process.cwd() },
    kernel: { plugins: { resolveService: () => undefined } },
  };
  return { ctx, registered, dispose: () => dispose?.() };
}

describe('MCP 工具级策略', () => {
  it('优先级：精确工具名 > 通配 * > server 级默认；审批与启用独立', () => {
    const cfg: ServerCfg = {
      type: 'stdio',
      command: 'x',
      toolPolicies: {
        '*': { approval: false, reason: '通配默认免审批' },
        read_file: { approval: true, reason: '读取敏感文件需审批' },
        write_file: { enabled: false, reason: '禁止写文件' },
      },
    };
    assert.deepEqual(resolveMcpToolPolicy(cfg, 'read_file'), {
      enabled: true,
      approval: true,
      policySource: 'tool',
      reason: '读取敏感文件需审批',
    });
    assert.deepEqual(resolveMcpToolPolicy(cfg, 'write_file'), {
      enabled: false,
      approval: false,
      policySource: 'tool',
      reason: '禁止写文件',
    });
    const other = resolveMcpToolPolicy(cfg, 'list_dir');
    assert.equal(other.enabled, true);
    assert.equal(other.approval, false);
    assert.equal(other.policySource, 'wildcard');
    assert.equal(other.reason, '通配默认免审批');
    const fallback = resolveMcpToolPolicy({}, 'unknown');
    assert.equal(fallback.approval, true);
    assert.equal(fallback.enabled, true);
    assert.equal(fallback.policySource, 'server');
    const gate = assessApprovalGate(cfg, 'srv/read_file', { approval: true, reason: '读取敏感文件需审批' });
    assert.equal(gate.needsApproval, true);
    assert.match(gate.reason, /读取敏感文件需审批/);
  });

  it('注册计划遵守 allowlist、工具禁用、审批覆盖与名称冲突', () => {
    const cfg: ServerCfg = {
      type: 'stdio',
      tools: ['read_file', 'write_file', 'foo.bar', 'foo_bar'],
      toolPolicies: {
        read_file: { approval: true, reason: '需确认' },
        write_file: { enabled: false, reason: '危险写操作' },
        '*': { approval: false },
      },
    };
    const exposed = [{ name: 'read_file' }, { name: 'write_file' }, { name: 'ignored' }, { name: 'foo.bar' }, { name: 'foo_bar' }];
    const plan = planMcpTools('demo', exposed, cfg);
    assert.deepEqual(
      plan.enabled.map((tool) => tool.name),
      ['read_file', 'foo.bar'],
    );
    assert.equal(plan.skipped, 3);
    assert.equal(plan.disabled, 3);
    const states = new Map(plan.states.map((state) => [state.name, state]));
    assert.equal(states.get('read_file')?.enabled, true);
    assert.equal(states.get('read_file')?.approval, true);
    assert.equal(states.get('write_file')?.enabled, false);
    assert.match(String(states.get('write_file')?.reason), /危险写操作/);
    assert.equal(states.get('ignored')?.enabled, false);
    assert.match(String(states.get('ignored')?.reason), /allowlist/);
    assert.equal(states.get('foo.bar')?.enabled, true);
    assert.equal(states.get('foo_bar')?.enabled, false);
    assert.match(String(states.get('foo_bar')?.reason), /名称冲突/);

    const conn = { initialize: async () => {}, toolsList: async () => [], toolsCall: async () => ({}), close() {} };
    const wrappedByPolicy = wrapMcpTool('demo', { name: 'read_file' }, conn, cfg);
    assert.equal(wrappedByPolicy.approval, true);
    assert.match(String(wrappedByPolicy.limits), /需确认|read_file/);
    const wildcardOff = wrapMcpTool('demo', { name: 'other' }, conn, { ...cfg, tools: [] });
    assert.equal(wildcardOff.approval, false);
    assert.match(String(wildcardOff.limits), /工具策略/);
  });
});

describe('MCP 运行时：工具策略注册与连接诊断', () => {
  it('按策略注册工具，并记录成功/失败与重连诊断', { timeout: 20_000 }, async () => {
    const bad: ServerCfg = { type: 'stdio', command: process.execPath, args: ['-e', 'process.exit(1)'] };
    const demo: ServerCfg = {
      type: 'stdio',
      command: process.execPath,
      args: ['-e', MCP_FIXTURE],
      toolPolicies: {
        beta: { enabled: false, reason: '测试禁用 beta' },
        gamma: { approval: false, reason: '只读工具免审批' },
      },
      tools: ['alpha', 'beta', 'gamma'],
    };
    const { ctx, registered, dispose } = fakeContext({ demo, bad });
    const runtime = new McpRuntime(ctx as never);
    try {
      await runtime.start();
      assert.deepEqual([...registered.keys()].filter((name) => name.startsWith('mcp_demo_')).sort(), ['mcp_demo_alpha', 'mcp_demo_gamma']);
      assert.equal(registered.get('mcp_demo_alpha').approval, true);
      assert.equal(registered.get('mcp_demo_gamma').approval, false);
      assert.equal(registered.has('mcp_demo_beta'), false);
      const snapshot = runtime.statusSnapshot();
      const demoStatus = snapshot.find((item) => item.name === 'demo')!;
      assert.equal(demoStatus.state, 'connected');
      assert.equal(demoStatus.tools, 2);
      assert.equal(demoStatus.skippedTools, 1);
      assert.equal(demoStatus.disabledTools, 1);
      assert.equal(demoStatus.attempt, 1);
      assert.equal(demoStatus.consecutiveFailures, 0);
      assert.equal(demoStatus.reconnectAttempts, 0);
      assert.equal(typeof demoStatus.connectedAt, 'number');
      assert.equal(typeof demoStatus.lastDurationMs, 'number');
      const states = demoStatus.toolStates as { name: string; enabled: boolean; approval: boolean; reason?: string }[];
      assert.equal(states.find((state) => state.name === 'beta')?.enabled, false);
      assert.match(String(states.find((state) => state.name === 'beta')?.reason), /测试禁用/);
      assert.equal(states.find((state) => state.name === 'gamma')?.approval, false);
      assert.ok(demoStatus.policies && (demoStatus.policies as Record<string, unknown>).beta);
      const call = await registered.get('mcp_demo_gamma').handler({}, { turn: 0, trace: { startStep: () => ({ finish() {} }) } });
      assert.equal(call.ok, true);
      assert.equal(call.data.text, 'called:gamma');

      const statusTool = registered.get('mcp_status');
      assert.ok(statusTool, '应注册 mcp_status 工具');
      const statusResult = await statusTool.handler({ server: 'demo' });
      assert.equal(statusResult.ok, true);
      assert.equal(statusResult.data.count, 1);
      assert.equal(statusResult.data.servers[0].name, 'demo');
      assert.equal(statusResult.data.servers[0].toolStates.length, 3);

      const badStatus = snapshot.find((item) => item.name === 'bad')!;
      assert.equal(badStatus.state, 'error');
      assert.equal(badStatus.attempt, 1);
      assert.equal(badStatus.consecutiveFailures, 1);
      assert.equal(typeof badStatus.lastAttemptAt, 'number');
      assert.equal(typeof badStatus.lastErrorAt, 'number');
      assert.equal(typeof badStatus.error, 'string');
      const prevErrorAt = badStatus.lastErrorAt as number;
      await assert.rejects(() => runtime.refresh('bad', bad, true));
      runtime.cleanupServer('bad', bad, new Error('still broken'));
      const after = runtime.statusSnapshot().find((item) => item.name === 'bad')!;
      assert.equal(after.attempt, 2);
      assert.equal(after.reconnectAttempts, 1);
      assert.equal(after.consecutiveFailures, 2);
      assert.ok((after.lastReconnectAt as number) >= 0);
      assert.ok((after.lastErrorAt as number) >= prevErrorAt);
    } finally {
      dispose();
    }
  });
});
