/** 工具模块全供应商适配：宽松名称解析、带前后缀 JSON 修复、manage_tools 容错。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTool, resolveToolByName } from '../agent-tool-resolve';
import { repairToolArgs } from '../tool-args-normalize';
import { createManagerTool } from '../../../kernel/tool-discovery-manager';
import type { CatalogState } from '../../../kernel/tool-discovery-manager';
import type { ToolDef } from '../../../kernel/plugin-api';

function tool(name: string): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    name,
    description: `${name} 工具`,
    parameters: { type: 'object', properties: {}, required: [] },
    sideEffect: 'read',
    risk: 'low',
    outputSchema: {},
    handler: async () => ({ ok: true }),
  } as ToolDef;
}

test('工具名宽松解析：大小写/分隔符变体唯一命中，歧义时不乱选', () => {
  const list = [{ name: 'read_file' }, { name: 'mcp_fs_read_file' }];
  assert.equal(resolveToolByName(list, 'Read-File')?.name, 'read_file');
  assert.equal(resolveToolByName(list, 'MCP FS READ FILE')?.name, 'mcp_fs_read_file');
  assert.equal(resolveToolByName(list, 'read'), undefined);
  assert.equal(resolveToolByName([{ name: 'a.b' }, { name: 'a_b' }], 'A-B'), undefined);
});

test('工具参数修复：允许模型在 JSON 前带解释文字，并保持业务值不变', () => {
  const repaired = repairToolArgs('好的，参数如下：\n{"path":"src/a.ts","nested":{"x":1}}\n请执行。');
  assert.equal(repaired.ok, true);
  assert.deepEqual(repaired.args, { path: 'src/a.ts', nested: { x: 1 } });
  assert.ok(repaired.repaired.includes('extract-json-object'));
});

test('manage_tools 对大小写/分隔符工具名与能力别名容错，不放大授权', () => {
  const readTool = tool('read_file');
  const runtime = {
    authorized: [readTool],
    byName: new Map([[readTool.name, readTool]]),
    capabilities: [
      {
        key: 'fs.read',
        owner: 'fs-plugin',
        descriptor: { id: 'fs.read', name: 'Read File', description: '读取文件', tools: ['read_file'], aliases: ['读取文件'] },
      },
    ],
  };
  const state: CatalogState = {
    enabled: new Set(),
    released: new Set(),
    selectedCapabilities: new Set(),
    conflicts: [],
    runtime,
    small: false,
  } as CatalogState;
  const manager = createManagerTool(runtime, state);
  return (async () => {
    const enabled = (await manager.handler({ action: 'enable', names: ['READ-FILE'] }, {} as never)) as {
      ok: boolean;
      data?: { enabled: string[] };
    };
    assert.equal(enabled.ok, true);
    assert.deepEqual(enabled.data?.enabled, ['read_file']);
    assert.equal(state.enabled.has('read_file'), true);

    const byAlias = (await manager.handler({ action: 'enable', names: ['读取文件'] }, {} as never)) as {
      ok: boolean;
      data?: { capabilities?: string[] };
    };
    assert.equal(byAlias.ok, true);
    assert.deepEqual(byAlias.data?.capabilities, ['fs.read']);

    const bad = (await manager.handler({ action: 'enable', names: ['write_file'] }, {} as never)) as { ok: boolean; error?: string };
    assert.equal(bad.ok, false);
    assert.match(bad.error ?? '', /不存在或未授权/);

    const call = (await manager.handler({ action: 'call', name: 'READ_FILE', arguments: {} }, {} as never)) as {
      failure?: { code: string };
    };
    assert.equal(call.failure?.code, 'TOOL_CALL_REQUIRES_PREFLIGHT');
  })();
});

test('resolveTool 宽松解析直接调用名，并对未知工具给出近似建议', () => {
  const readTool = tool('read_file');
  const resolved = resolveTool({
    opts: {},
    tc: { id: 'c1', function: { name: 'Read-File', arguments: '{"path":"a"}' } },
    issuedTools: [readTool],
    issuedAuthorizedTools: [readTool],
    toolDefs: [readTool],
  });
  assert.equal(resolved.tool?.name, 'read_file');
  assert.equal(resolved.argsError, null);

  const missing = resolveTool({
    opts: {},
    tc: { id: 'c2', function: { name: 'read_fil', arguments: '{}' } },
    issuedTools: [readTool],
    issuedAuthorizedTools: [readTool],
    toolDefs: [readTool],
  });
  assert.equal(missing.error?.code, 'TOOL_NOT_FOUND');
  assert.match(missing.error?.message ?? '', /你是不是想用: read_file/);
});
