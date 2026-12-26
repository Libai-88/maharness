import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { ServerLifecycle } from '../lifecycle';
import type { RunService } from '../run-service';
import { McpLoopbackBridge } from '../mcp-loopback/bridge';
import { getLoopbackBridge, startLoopbackBridge } from '../mcp-loopback/bridge-host';
import { invokeLoopbackTool } from '../mcp-loopback/tools';
import type { LoopbackToolDeps, LoopbackTurnBinding, LoopbackTurnCall } from '../mcp-loopback/types';
import { searchWorkspaceFiles } from '../mcp-loopback/workspace-search';

interface ToolResultText {
  ok: boolean;
  error?: string;
  data?: Record<string, unknown>;
}

function fakeDeps(overrides: Partial<LoopbackToolDeps> = {}) {
  const calls = { search: [] as string[], skill: [] as string[], spawn: 0, wait: [] as string[], cancel: [] as string[], approve: 0 };
  const deps: LoopbackToolDeps = {
    async searchMaterials({ query }, turn) {
      calls.search.push(`${query}@${turn.binding.workspaceId}`);
      return { ok: true, data: { query, matches: [{ path: 'README.md', snippet: '命中' }] } };
    },
    async getSkill({ name }) {
      calls.skill.push(name);
      return { ok: true, data: { name, content: '# skill' } };
    },
    async spawnSubagent() {
      calls.spawn += 1;
      return { ok: true, childRunId: `child-${calls.spawn}` };
    },
    async waitSubagent({ childRunId }) {
      calls.wait.push(childRunId);
      return { status: 'completed', answer: `完成 ${childRunId}` };
    },
    async cancelSubagent(childRunId) {
      calls.cancel.push(childRunId);
    },
    ...overrides,
  };
  return { deps, calls };
}

function parentBinding(patch: Partial<LoopbackTurnBinding> = {}): LoopbackTurnBinding {
  return {
    tenantId: 'tenant-1',
    sessionId: 'sess-parent',
    runId: 'run-parent',
    workspaceId: 'ws-1',
    depth: 1,
    ancestors: [],
    ...patch,
  };
}

async function rpc(
  endpoint: string,
  credential: string | undefined,
  method: string,
  params?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await response.text();
  return { status: response.status, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
}

function toolText(body: Record<string, unknown>): ToolResultText {
  const result = body.result as { content: { text: string }[] };
  return JSON.parse(result.content[0].text) as ToolResultText;
}

test('loopback MCP 仅监听 127.0.0.1，凭据校验失败返回 401，白名单只暴露只读/低副作用工具', async () => {
  const { deps, calls } = fakeDeps();
  const bridge = new McpLoopbackBridge({ deps });
  try {
    const bound = await bridge.start();
    assert.equal(bound.host, '127.0.0.1');
    assert.match(bridge.baseUrl ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
    const issued = bridge.issueTurn(parentBinding());
    assert.equal(issued.endpoint, `${bridge.baseUrl}/mcp/${issued.turnRef}`);
    assert.ok(!JSON.stringify(bridge.registry.snapshot(issued.turnRef)).includes(issued.credential));

    assert.equal((await rpc(issued.endpoint, undefined, 'initialize')).status, 401);
    assert.equal((await rpc(issued.endpoint, 'wrong-token', 'initialize')).status, 401);
    const init = await rpc(issued.endpoint, issued.credential, 'initialize');
    assert.equal(init.status, 200);
    assert.equal((init.body.result as { serverInfo: { name: string } }).serverInfo.name, 'maharness');

    const listed = await rpc(issued.endpoint, issued.credential, 'tools/list');
    const names = (listed.body.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    assert.deepEqual(names, ['search_materials', 'get_skill', 'run_internal_subagent']);

    const searched = toolText(
      await rpc(issued.endpoint, issued.credential, 'tools/call', { name: 'search_materials', arguments: { query: '红外' } }).then(
        (r) => r.body,
      ),
    );
    assert.equal(searched.ok, true);
    assert.deepEqual(calls.search, ['红外@ws-1']);
    assert.equal(
      toolText((await rpc(issued.endpoint, issued.credential, 'tools/call', { name: 'get_skill', arguments: { name: 'ftir' } })).body).ok,
      true,
    );

    const writeCall = await rpc(issued.endpoint, issued.credential, 'tools/call', { name: 'write_file', arguments: { path: 'a.txt' } });
    assert.ok(writeCall.body.error);
    const call: LoopbackTurnCall = {
      turnRef: issued.turnRef,
      binding: issued.binding,
      readOnly: false,
      trackChild: () => undefined,
      children: () => [],
    };
    const direct = await invokeLoopbackTool('write_file', { path: 'a.txt' }, call, deps);
    assert.equal(direct.ok, false);
    assert.match(direct.error ?? '', /APPROVAL_REQUIRED/);
  } finally {
    await bridge.close();
  }
});

test('只读凭据不能派活：tools/list 隐藏且调用返回 FORBIDDEN_READONLY', async () => {
  const { deps, calls } = fakeDeps();
  const bridge = new McpLoopbackBridge({ deps });
  try {
    await bridge.start();
    const issued = bridge.issueTurn(parentBinding({ principalRole: 'readonly' }));
    const listed = await rpc(issued.endpoint, issued.credential, 'tools/list');
    const names = (listed.body.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    assert.deepEqual(names, ['search_materials', 'get_skill']);
    const call = await rpc(issued.endpoint, issued.credential, 'tools/call', {
      name: 'run_internal_subagent',
      arguments: { action: 'spawn', objective: '写总结' },
    });
    assert.ok(call.body.error);
    const readonlyCall: LoopbackTurnCall = {
      turnRef: issued.turnRef,
      binding: issued.binding,
      readOnly: true,
      trackChild: () => undefined,
      children: () => [],
    };
    const parsed = await invokeLoopbackTool('run_internal_subagent', { action: 'spawn', objective: '写总结' }, readonlyCall, deps);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error ?? '', /FORBIDDEN_READONLY/);
    assert.equal(calls.spawn, 0);
  } finally {
    await bridge.close();
  }
});

test('Spawn/Wait 仅限本 turn 子任务，深度 2 拒绝继续派发，父轮次结束撤销凭据并取消未完成子任务', async () => {
  const { deps, calls } = fakeDeps();
  const bridge = new McpLoopbackBridge({ deps });
  try {
    await bridge.start();
    const issued = bridge.issueTurn(parentBinding());
    const spawned = toolText(
      (
        await rpc(issued.endpoint, issued.credential, 'tools/call', {
          name: 'run_internal_subagent',
          arguments: { action: 'spawn', objective: '整理结论' },
        })
      ).body,
    );
    assert.equal(spawned.ok, true);
    assert.equal(spawned.data?.childRunId, 'child-1');

    const waited = toolText(
      (
        await rpc(issued.endpoint, issued.credential, 'tools/call', {
          name: 'run_internal_subagent',
          arguments: { action: 'wait', childRunId: 'child-1', timeoutMs: 1000 },
        })
      ).body,
    );
    assert.equal(waited.ok, true);
    assert.equal(waited.data?.status, 'completed');
    assert.deepEqual(calls.wait, ['child-1']);

    const foreign = toolText(
      (
        await rpc(issued.endpoint, issued.credential, 'tools/call', {
          name: 'run_internal_subagent',
          arguments: { action: 'wait', childRunId: 'child-other' },
        })
      ).body,
    );
    assert.equal(foreign.ok, false);
    assert.match(foreign.error ?? '', /CHILD_NOT_OWNED/);

    toolText(
      (
        await rpc(issued.endpoint, issued.credential, 'tools/call', {
          name: 'run_internal_subagent',
          arguments: { action: 'spawn', objective: '第二个子任务' },
        })
      ).body,
    );
    const revoked = await bridge.revokeByRun('run-parent', 'parent_turn_ended');
    assert.equal(revoked.length, 1);
    assert.deepEqual(calls.cancel, ['child-1', 'child-2']);
    const afterRevoke = await rpc(issued.endpoint, issued.credential, 'initialize');
    assert.equal(afterRevoke.status, 401);
    assert.match((afterRevoke.body.error as { message: string }).message, /revoked/i);

    assert.throws(() => bridge.registry.issue(parentBinding({ ancestors: ['run-parent'] })), /LOOPBACK_ANCESTRY_CYCLE/);
    const deepBinding = parentBinding({ sessionId: 'sess-deep', runId: 'run-deep', depth: 2, ancestors: ['run-parent'] });
    const deep = bridge.issueTurn(deepBinding);
    const deepCall = toolText(
      (
        await rpc(deep.endpoint, deep.credential, 'tools/call', {
          name: 'run_internal_subagent',
          arguments: { action: 'spawn', objective: '第三层' },
        })
      ).body,
    );
    assert.equal(deepCall.ok, false);
    assert.match(deepCall.error ?? '', /DEPTH_LIMIT/);
    assert.equal(calls.spawn, 2);
  } finally {
    await bridge.close();
  }
});

test('startLoopbackBridge 仅在显式开启时启动，并在父任务终态回调时撤销凭据', async () => {
  let onTerminal: ((runId: string, status: string) => void) | undefined;
  let dispose: (() => void | Promise<void>) | undefined;
  const fakeRuns = {
    active: new Map(),
    subscribe: () => () => undefined,
    delegate: async () => {
      throw new Error('unused');
    },
    cancel: () => undefined,
    onTerminal: (listener: (runId: string, status: string) => void) => {
      onTerminal = listener;
      return () => {
        onTerminal = undefined;
      };
    },
  };
  const options = {
    kernel: { plugins: { resolveService: () => undefined } } as unknown as Kernel,
    store: { listWorkspaces: () => [] } as unknown as Store,
    runs: fakeRuns as unknown as RunService,
    lifecycle: { defer: (fn: () => void | Promise<void>) => (dispose = fn) } as unknown as ServerLifecycle,
  };
  assert.equal(startLoopbackBridge({ ...options, enabled: false }), undefined);
  assert.equal(getLoopbackBridge(), undefined);

  const bridge = startLoopbackBridge({ ...options, enabled: true });
  assert.ok(bridge);
  for (let i = 0; i < 40 && !bridge!.baseUrl; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(bridge!.baseUrl ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(getLoopbackBridge(), bridge);
  const issued = bridge!.issueTurn(parentBinding());
  assert.equal(bridge!.registry.authenticate(issued.turnRef, issued.credential).ok, true);

  onTerminal?.('run-parent', 'completed');
  for (let i = 0; i < 20 && bridge!.registry.authenticate(issued.turnRef, issued.credential).ok; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const auth = bridge!.registry.authenticate(issued.turnRef, issued.credential);
  assert.equal(auth.ok, false);
  assert.equal(auth.ok ? '' : auth.reason, 'revoked');

  await dispose?.();
  assert.equal(getLoopbackBridge(), undefined);
});

test('searchWorkspaceFiles 只读有界搜索并跳过密钥、依赖目录与符号链接', () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-loopback-'));
  try {
    writeFileSync(join(root, 'notes.md'), '# 实验\n红外谱图处理记录\n');
    writeFileSync(join(root, '.env'), 'TOKEN=红外\n');
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules', 'dep.md'), '红外依赖\n');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'report.txt'), '无关内容\n');
    const matches = searchWorkspaceFiles(root, '红外', 10);
    assert.deepEqual(
      matches.map((match) => match.path),
      ['notes.md'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
