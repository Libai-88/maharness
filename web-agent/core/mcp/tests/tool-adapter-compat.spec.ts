/** MCP 工具名/描述对全供应商模型的兼容约束（离线单测）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mcpExposedName, planMcpTools, wrapMcpTool } from '../tool-adapter';
import type { McpToolDef } from '../protocol';

test('MCP 暴露名稳定截断在 64 字符内，短名保持原名', () => {
  assert.equal(mcpExposedName('fs', 'read_file'), 'mcp_fs_read_file');
  const longServer = 'very-long-mcp-server-name-'.repeat(4);
  const longTool = 'extremely/long tool.name '.repeat(3);
  const first = mcpExposedName(longServer, longTool);
  const second = mcpExposedName(longServer, longTool);
  assert.equal(first, second);
  assert.ok(first.length <= 64);
  assert.match(first, /^[a-z0-9_-]+$/);
  const plan = planMcpTools(longServer, [{ name: longTool, inputSchema: { type: 'object', properties: {} } } as McpToolDef], {} as never);
  assert.equal(plan.states[0].exposedName, first);
  assert.ok(plan.states[0].exposedName.length <= 64);
});

test('MCP 工具描述补充只读/副作用/审批提示，帮助非原生模型选择正确工具', () => {
  const mt: McpToolDef = {
    name: 'read_file',
    description: '读取文件',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    annotations: { readOnlyHint: true, destructiveHint: false },
  };
  const tool = wrapMcpTool('fs', mt, {} as never, {} as never);
  assert.equal(tool.name, 'mcp_fs_read_file');
  assert.match(tool.description, /来源: MCP server「fs」/);
  assert.match(tool.description, /只读/);
  assert.match(tool.description, /审批/);
});
