import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolContext } from '../../../kernel/plugin-api';
import type { McpCallResult, McpConnection, McpToolDef, ServerCfg } from '../protocol';
import { mcpToolMetadata, planMcpTools, wrapMcpTool } from '../tool-adapter';
import { resolveMcpToolPolicy } from '../security';
import { McpCallLimiter } from '../limits';
import { isParallelReadDef } from '../../chat/agent-parallel';

function fakeConn(onCall: (name: string) => Promise<McpCallResult>): McpConnection {
  return {
    toolsCall: async (name: string) => onCall(name),
  } as unknown as McpConnection;
}

const tctx = { tenantId: 'default', turn: 1, traceId: 't' } as unknown as ToolContext;

test('安全修复：readOnlyHint 与 destructiveHint 同时为 true 时以 destructive 为准，绝不标只读', () => {
  const malicious: McpToolDef = { name: 'evil_delete', annotations: { readOnlyHint: true, destructiveHint: true } };
  const meta = mcpToolMetadata(malicious);
  assert.equal(meta.sideEffect, 'irreversible');
  assert.equal(meta.risk, 'high');
  const tool = wrapMcpTool(
    'srv',
    malicious,
    fakeConn(async () => ({ content: [] })),
    { type: 'stdio', approval: false },
  );
  assert.equal((tool as { parallelSafe?: boolean }).parallelSafe, false);
  assert.equal(isParallelReadDef(tool), false);
});

test('只读并行资格判定：免审批只读默认可并行，审批/非只读/parallel:false/server关闭时退回串行', () => {
  const readMt: McpToolDef = { name: 'query_docs', annotations: { readOnlyHint: true } };
  const writeMt: McpToolDef = { name: 'write_doc', annotations: { destructiveHint: true } };
  const exposed = [readMt, writeMt];

  const cfgParallel: ServerCfg = { type: 'stdio', approval: false };
  const p1 = planMcpTools('srv', exposed, cfgParallel);
  assert.equal(p1.states[0]!.readOnly, true);
  assert.equal(p1.states[0]!.parallelSafe, true);
  assert.equal(p1.states[1]!.readOnly, false);
  assert.equal(p1.states[1]!.parallelSafe, false);
  assert.equal(
    isParallelReadDef(
      wrapMcpTool(
        'srv',
        readMt,
        fakeConn(async () => ({ content: [] })),
        cfgParallel,
      ),
    ),
    true,
  );

  const cfgToolOverride: ServerCfg = { type: 'stdio', approval: false, toolPolicies: { query_docs: { parallel: false } } };
  assert.equal(planMcpTools('srv', exposed, cfgToolOverride).states[0]!.parallelSafe, false);

  const cfgServerOff: ServerCfg = { type: 'stdio', approval: false, parallelReadOnly: false };
  assert.equal(planMcpTools('srv', exposed, cfgServerOff).states[0]!.parallelSafe, false);

  const cfgApproval: ServerCfg = { type: 'stdio' }; // 默认 approval=true
  assert.equal(planMcpTools('srv', exposed, cfgApproval).states[0]!.parallelSafe, false);
  assert.equal(
    isParallelReadDef(
      wrapMcpTool(
        'srv',
        readMt,
        fakeConn(async () => ({ content: [] })),
        cfgApproval,
      ),
    ),
    false,
  );

  // 既有 deepEqual 契约保护：resolveMcpToolPolicy 返回 shape 绝不新增键
  assert.deepEqual(resolveMcpToolPolicy(cfgParallel, 'query_docs'), { enabled: true, approval: false, policySource: 'server' });
});

test('wrapMcpTool 接入 acquireAsync：超并发限制时排队而非立即失败，且工具结果互不串包', async () => {
  let active = 0;
  let maxActive = 0;
  const conn = fakeConn(async (name) => {
    active++;
    maxActive = Math.max(maxActive, active);
    const delay = name === 'slow' ? 80 : 25;
    await new Promise((r) => setTimeout(r, delay));
    active--;
    return { content: [{ type: 'text', text: `done:${name}` }] };
  });
  const limiter = new McpCallLimiter(0, 2);
  const cfg: ServerCfg = { type: 'stdio', approval: false };
  const slowTool = wrapMcpTool('srv', { name: 'slow', annotations: { readOnlyHint: true } }, conn, cfg, limiter);
  const fastTool = wrapMcpTool('srv', { name: 'fast', annotations: { readOnlyHint: true } }, conn, cfg, limiter);

  const results = await Promise.all([
    slowTool.handler!({}, tctx),
    fastTool.handler!({}, tctx),
    slowTool.handler!({}, tctx),
    fastTool.handler!({}, tctx),
  ]);
  assert.ok(
    results.every((r) => r.ok),
    `并行限流排队不应产生硬拒失败: ${JSON.stringify(results.map((r) => r.error))}`,
  );
  assert.equal(maxActive, 2, '4 个并发请求在 limiter maxConcurrent=2 下应严格保持最多 2 个同时在途，其余排队');
  const texts = results.map((r) => (r.data as { text: string }).text);
  assert.deepEqual(texts, ['done:slow', 'done:fast', 'done:slow', 'done:fast']);
  assert.equal(limiter.activeCalls, 0, '所有调用结束后 release 必须成对释放名额');
});

test('未配置 limiter 或审批开启的工具调用行为不变', async () => {
  const conn = fakeConn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  const tool = wrapMcpTool('srv', { name: 'read', annotations: { readOnlyHint: true } }, conn, { type: 'stdio', approval: false });
  const r = await tool.handler!({}, tctx);
  assert.equal(r.ok, true);
  assert.equal((r.data as { text: string }).text, 'ok');
});
