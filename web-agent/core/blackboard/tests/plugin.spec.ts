import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import blackboard from '../index';

type ToolData = {
  value?: unknown;
  entries?: Array<{ key: string }>;
  key?: string;
  applied?: boolean;
  merged?: boolean;
  ignoredReason?: string;
  removed?: number;
};
type Tool = {
  name: string;
  handler: (
    args: Record<string, unknown>,
    ctx: { sessionId?: string; tenantId?: string },
  ) => Promise<{ ok: boolean; data?: ToolData; error?: string }>;
};

function tool(tools: Map<string, Tool>, name: string): Tool {
  const hit = tools.get(name);
  if (!hit) throw new Error(`缺少工具：${name}`);
  return hit;
}

function loadTools(root: string): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  const ctx = {
    paths: { data: root },
    register(entry: { kind?: string; tool?: Tool }) {
      if (entry.kind === 'tool' && entry.tool) tools.set(entry.tool.name, entry.tool);
    },
    logger: { info() {}, warn() {}, error() {} },
  };
  (blackboard.onLoad as (value: unknown) => void)(ctx);
  return tools;
}

describe('共享黑板', () => {
  it('按会话隔离写入、读取、列出和删除', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      const put = tool(tools, 'blackboard_put');
      const get = tool(tools, 'blackboard_get');
      const list = tool(tools, 'blackboard_list');
      const del = tool(tools, 'blackboard_delete');
      const a = { sessionId: 'session-a' };
      const b = { sessionId: 'session-b' };
      assert.equal((await put.handler({ key: 'plan', value: { steps: 3 } }, a)).ok, true);
      assert.equal((await put.handler({ key: 'plan', value: 'other' }, b)).ok, true);
      assert.deepEqual((await get.handler({ key: 'plan' }, a)).data?.value, { steps: 3 });
      assert.equal((await get.handler({ key: 'plan' }, b)).data?.value, 'other');
      assert.equal((await list.handler({}, a)).data?.entries?.length, 1);
      assert.equal((await del.handler({ key: 'plan' }, a)).ok, true);
      assert.equal((await get.handler({ key: 'plan' }, a)).ok, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('重启后从磁盘恢复', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      await tool(tools, 'blackboard_put').handler({ key: 'result', value: 'ready' }, { sessionId: 's' });
      const reloaded = loadTools(root);
      assert.equal((await tool(reloaded, 'blackboard_get').handler({ key: 'result' }, { sessionId: 's' })).data?.value, 'ready');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('拒绝超大值', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      const result = await tool(tools, 'blackboard_put').handler({ key: 'big', value: 'x'.repeat(20_001) }, { sessionId: 's' });
      assert.equal(result.ok, false);
      assert.match(String(result.error), /过长/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('多子代理冲突策略：merge 浅合并、keep-both 保留双份、lww 拒绝过期写入', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      const put = tool(tools, 'blackboard_put');
      const get = tool(tools, 'blackboard_get');
      const s = { sessionId: 'multi-agent' };
      await put.handler({ key: 'report', value: { a: 1, shared: 'first' }, tags: ['agent-a'] }, s);
      const merged = await put.handler({ key: 'report', value: { b: 2, shared: 'second' }, tags: ['agent-b'], strategy: 'merge' }, s);
      assert.equal(merged.data?.merged, true);
      assert.deepEqual((await get.handler({ key: 'report' }, s)).data?.value, { a: 1, b: 2, shared: 'second' });
      const both1 = await put.handler({ key: 'note', value: 'A', strategy: 'keep-both' }, s);
      const both2 = await put.handler({ key: 'note', value: 'B', strategy: 'keep-both' }, s);
      assert.notEqual(both1.data?.key, both2.data?.key);
      assert.equal((await get.handler({ key: String(both1.data?.key) }, s)).data?.value, 'A');
      assert.equal((await get.handler({ key: String(both2.data?.key) }, s)).data?.value, 'B');
      const first = await put.handler({ key: 'clock', value: 'v1', strategy: 'lww' }, s);
      const stale = await put.handler({ key: 'clock', value: 'v2', strategy: 'lww', expectedUpdatedAt: 1 }, s);
      assert.equal(first.data?.applied, true);
      assert.equal(stale.data?.applied, false);
      assert.equal(stale.data?.ignoredReason, 'stale_lww');
      assert.equal((await get.handler({ key: 'clock' }, s)).data?.value, 'v1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('TTL 过期后 get 不可见、purgeExpired 清理并持久化', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      const put = tool(tools, 'blackboard_put');
      const get = tool(tools, 'blackboard_get');
      const s = { sessionId: 'ttl' };
      const written = await put.handler({ key: 'ephemeral', value: 'soon-gone', ttlMs: 5 }, s);
      assert.equal(written.ok, true);
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal((await get.handler({ key: 'ephemeral' }, s)).ok, false);
      await put.handler({ key: 'ephemeral-2', value: 'x', ttlMs: 5 }, s);
      await new Promise((resolve) => setTimeout(resolve, 15));
      const purged = await tool(tools, 'blackboard_purge').handler({}, s);
      assert.equal(purged.data?.removed, 1);
      const reloaded = loadTools(root);
      assert.equal((await tool(reloaded, 'blackboard_get').handler({ key: 'ephemeral-2' }, s)).ok, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('同会话名的不同租户互不可见', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-blackboard-'));
    try {
      const tools = loadTools(root);
      const put = tool(tools, 'blackboard_put');
      const get = tool(tools, 'blackboard_get');
      const a = { sessionId: 'shared-session', tenantId: 'tenant-a' };
      const b = { sessionId: 'shared-session', tenantId: 'tenant-b' };
      assert.equal((await put.handler({ key: 'result', value: 'A' }, a)).ok, true);
      assert.equal((await put.handler({ key: 'result', value: 'B' }, b)).ok, true);
      assert.equal((await get.handler({ key: 'result' }, a)).data?.value, 'A');
      assert.equal((await get.handler({ key: 'result' }, b)).data?.value, 'B');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
