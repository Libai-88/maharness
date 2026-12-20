import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolDef } from '../types';
import { createToolCatalog, catalogToolEnabled } from '../tool-discovery';

function tool(name: string): ToolDef {
  return {
    version: '2.1.0',
    permissions: [],
    sideEffect: 'read',
    outputSchema: {},
    name,
    description: `${name} ${'目录工具描述'.repeat(30)}`,
    parameters: { type: 'object', properties: {} },
    async handler() {
      return { ok: true, data: name };
    },
  };
}

function payloadOf(tools: ToolDef[]): string {
  return JSON.stringify(tools.map((item) => ({ name: item.name, description: item.description, parameters: item.parameters })));
}

test('manage_tools enable/release 不改变 tools payload，只改变可调用状态', async () => {
  const active = createToolCatalog([tool('read_file'), tool('special_tool')], [], 1);
  const before = payloadOf(active);
  assert.ok(active.some((item) => item.name === 'manage_tools'));
  assert.equal(
    active.some((item) => item.name === 'special_tool'),
    false,
  );
  const manage = active.find((item) => item.name === 'manage_tools')!;

  const enabled = await manage.handler({ action: 'enable', names: ['special_tool'] }, {} as never);
  assert.equal(enabled.ok, true);
  assert.equal(payloadOf(active), before);
  assert.equal(catalogToolEnabled(active, 'special_tool'), true);

  const released = await manage.handler({ action: 'release', names: ['special_tool'] }, {} as never);
  assert.equal(released.ok, true);
  assert.equal(payloadOf(active), before);
  assert.equal(catalogToolEnabled(active, 'special_tool'), false);
});
