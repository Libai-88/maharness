import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  capabilityConflicts,
  catalogToolEnabled,
  createToolCatalog,
  DEFAULT_SURFACE,
  refreshToolCatalog,
  releasedToolNames,
  selectedCapabilityNames,
  toolCatalogBudget,
} from '../tool-discovery';
import type { ToolContext, ToolDef } from '../types';

test('discovery exposes only run-authorized tools and activation stays scoped to that run', async () => {
  const tool: ToolDef = {
    version: '2.0.0',
    permissions: [],
    outputSchema: {},
    name: 'custom_lookup',
    description: 'Look up custom facts',
    parameters: { type: 'object' },
    sideEffect: 'read',
    handler: async () => ({ ok: true }),
  };
  const authorized = [
    tool,
    ...Array.from({ length: 16 }, (_, index) => ({ ...tool, name: `extension_${index}`, description: 'Extra capability' })),
  ];
  const active = createToolCatalog(authorized, [], 1);
  assert.equal(
    active.some((item) => item.name === tool.name),
    false,
  );
  const manage = active.find((item) => item.name === 'manage_tools')!;
  const context = {} as ToolContext;
  const found = await manage.handler({ action: 'search', query: 'facts' }, context);
  assert.equal((found.data as { tools: ToolDef[] }).tools[0].name, tool.name);
  assert.equal((await manage.handler({ action: 'enable', names: ['unauthorized'] }, context)).ok, false);
  const before = active.map((item) => item.name);
  assert.equal((await manage.handler({ action: 'enable', names: [tool.name] }, context)).ok, true);
  // enable 只改可调用状态，不改 tools payload
  assert.deepEqual(
    active.map((item) => item.name),
    before,
  );
  assert.equal(
    active.some((item) => item.name === tool.name),
    false,
  );
  assert.equal(catalogToolEnabled(active, tool.name), true);
  assert.equal(catalogToolEnabled(active, 'unauthorized'), false);
  assert.equal(
    createToolCatalog(authorized, [], 1).some((item) => item.name === tool.name),
    false,
  );
  assert.equal(catalogToolEnabled(createToolCatalog(authorized, [], 1), tool.name), false);
});

test('small authorized tool sets are directly usable without discovery round trips', () => {
  const tool: ToolDef = {
    name: 'append_record',
    version: '2.0.0',
    permissions: ['workspace.write'],
    parameters: { type: 'object' },
    outputSchema: {},
    description: 'Record an order',
    sideEffect: 'write',
    handler: async () => ({ ok: true }),
  };
  assert.deepEqual(
    createToolCatalog([tool]).map((item) => item.name),
    [tool.name],
  );
  assert.ok(createToolCatalog([tool]).some((item) => item.name === tool.name));
  assert.equal(
    createToolCatalog([]).some((item) => item.name === tool.name),
    false,
  );
});

test('restoring a catalog retains enabled tools only inside the current authorization ceiling', () => {
  const allowed: ToolDef = {
    name: 'custom_lookup',
    version: '2.0.0',
    permissions: [],
    parameters: { type: 'object' },
    outputSchema: {},
    description: 'lookup',
    sideEffect: 'read',
    handler: async () => ({ ok: true }),
  };
  assert.equal(
    createToolCatalog([allowed], [allowed.name]).some((tool) => tool.name === allowed.name),
    true,
  );
  assert.equal(
    createToolCatalog([], [allowed.name, 'unauthorized']).some((tool) => tool.name === allowed.name || tool.name === 'unauthorized'),
    false,
  );
});

test('schema volume controls discovery; restored and observation readers remain available', () => {
  const make = (name: string, description = name): ToolDef => ({
    name,
    description,
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    parameters: {},
    outputSchema: {},
    handler: async () => ({ ok: true }),
  });
  const tools = [make('z_custom', '细胞分析 ' + 'x'.repeat(10000)), make('recall_tool_result'), make('a_custom')];
  const first = createToolCatalog(tools, [], 600);
  assert.ok(first.some((tool) => tool.name === 'recall_tool_result'));
  assert.equal(
    first.some((tool) => tool.name === 'z_custom'),
    false,
  );
  const restoredZ = createToolCatalog(tools, ['z_custom'], 600);
  assert.equal(
    restoredZ.some((tool) => tool.name === 'z_custom'),
    false,
  );
  assert.equal(catalogToolEnabled(restoredZ, 'z_custom'), true);
  assert.deepEqual(
    createToolCatalog([make('b'), make('a')])
      .filter((tool) => tool.name !== 'manage_tools')
      .map((tool) => tool.name),
    ['a', 'b'],
  );
  assert.throws(() => createToolCatalog([make('a'), make('a')]), /TOOL_DEFINITION_CONFLICT/);
  const same = make('a');
  assert.equal(createToolCatalog([same, same]).filter((tool) => tool.name === 'a').length, 1);
});

test('refresh discovers new capabilities, retains explicit release and removes withdrawn tools', async () => {
  const tool: ToolDef = {
    name: 'initial',
    description: 'initial',
    version: '2.0.0',
    permissions: [],
    parameters: {},
    outputSchema: {},
    sideEffect: 'none',
    handler: async () => ({ ok: true }),
  };
  const fresh = { ...tool, name: 'new_plugin_tool' };
  const active = createToolCatalog([tool], [tool.name], 1);
  const payload = active.map((item) => item.name);
  assert.equal(
    active.some((item) => item.name === 'initial'),
    false,
  );
  assert.equal(catalogToolEnabled(active, 'initial'), true);
  const issued = [...active];
  await active.find((tool) => tool.name === 'manage_tools')!.handler({ action: 'release', names: ['initial'] }, {} as ToolContext);
  assert.equal(catalogToolEnabled(active, 'initial'), false);
  refreshToolCatalog(active, [tool, fresh], 2048);
  assert.deepEqual(
    active.map((item) => item.name),
    payload,
  );
  const result = await active
    .find((tool) => tool.name === 'manage_tools')!
    .handler({ action: 'search', query: 'new_plugin_tool' }, {} as ToolContext);
  assert.equal((result.data as { tools: ToolDef[] }).tools[0].name, fresh.name);
  await active.find((tool) => tool.name === 'manage_tools')!.handler({ action: 'enable', names: [fresh.name] }, {} as ToolContext);
  assert.equal(
    active.some((tool) => tool.name === fresh.name),
    false,
  );
  assert.equal(catalogToolEnabled(active, fresh.name), true);
  assert.equal(
    issued.some((tool) => tool.name === fresh.name),
    false,
  );
  refreshToolCatalog(active, [tool], 2048);
  assert.equal(catalogToolEnabled(active, fresh.name), false);
  const withdrawn = await active
    .find((tool) => tool.name === 'manage_tools')!
    .handler({ action: 'search', query: 'new_plugin_tool' }, {} as ToolContext);
  assert.equal((withdrawn.data as { tools: ToolDef[] }).tools.length, 0);
  assert.deepEqual(
    active.map((item) => item.name),
    payload,
  );
});

test('discovery supports exact names and Chinese descriptions', async () => {
  const tool: ToolDef = {
    name: 'cell_lookup',
    description: '细胞分析',
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    parameters: {},
    outputSchema: {},
    handler: async () => ({ ok: true }),
  };
  const manage = createToolCatalog([tool], [], 0).find((tool) => tool.name === 'manage_tools')!;
  for (const query of ['CELL_LOOKUP', '细胞', 'cell lookup']) {
    const result = await manage.handler({ action: 'search', query }, {} as ToolContext);
    assert.equal((result.data as { tools: ToolDef[] }).tools[0].name, tool.name);
  }
});

test('manage_tools 显式启用的 onDemand 工具跨轮刷新仍然保留', async () => {
  const tool: ToolDef = {
    name: 'present_view',
    description: 'view',
    version: '1.0.0',
    permissions: [],
    sideEffect: 'none',
    parameters: {},
    outputSchema: {},
    discovery: { onDemand: true, initial: false, keywords: ['view'] },
    handler: async () => ({ ok: true }),
  };
  const active = createToolCatalog([tool], [], 1);
  assert.equal(
    active.some((item) => item.name === 'present_view'),
    false,
  );
  await active.find((item) => item.name === 'manage_tools')!.handler({ action: 'enable', names: ['present_view'] }, {} as ToolContext);
  assert.equal(catalogToolEnabled(active, 'present_view'), true);
  assert.equal(
    active.some((item) => item.name === 'present_view'),
    false,
  );
  refreshToolCatalog(active, [tool], 2048);
  assert.equal(catalogToolEnabled(active, 'present_view'), true);
  assert.equal(
    active.some((item) => item.name === 'present_view'),
    false,
  );
});

test('small catalogs expose new capabilities directly and retain explicit releases through restore', async () => {
  const make = (name: string): ToolDef => ({
    name,
    description: name,
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    parameters: {},
    outputSchema: {},
    handler: async () => ({ ok: true }),
  });
  const tools = [make('a'), make('b')];
  const active = createToolCatalog([tools[0]]);
  refreshToolCatalog(active, tools, 4096);
  assert.deepEqual(
    active.map((tool) => tool.name),
    ['a', 'b'],
  );
  const large = createToolCatalog(tools, ['a'], 1);
  await large.find((tool) => tool.name === 'manage_tools')!.handler({ action: 'release', names: ['a'] }, {} as ToolContext);
  const restored = createToolCatalog(tools, [], 4096, releasedToolNames(large));
  assert.equal(
    restored.some((tool) => tool.name === 'a'),
    false,
  );
  assert.equal(
    restored.some((tool) => tool.name === 'b'),
    true,
  );
  await restored.find((tool) => tool.name === 'manage_tools')!.handler({ action: 'enable', names: ['a'] }, {} as ToolContext);
  refreshToolCatalog(restored, tools, 4096);
  // 大目录模式冻结 payload：重新 enable 的 a 只在可调用状态里，不回到 payload
  assert.equal(catalogToolEnabled(restored, 'a'), true);
  assert.equal(
    restored.some((tool) => tool.name === 'a'),
    false,
  );
  assert.equal(
    restored.some((tool) => tool.name === 'b'),
    true,
  );
  assert.deepEqual(createToolCatalog([]), []);
  assert.equal(toolCatalogBudget(1000), 85);
});

test('plugin discovery metadata is searchable without changing authorization or schema order', async () => {
  const tool: ToolDef = {
    name: 'lookup',
    description: 'lookup',
    version: '2.0.0',
    permissions: [],
    sideEffect: 'read',
    parameters: {},
    outputSchema: {},
    discovery: { initial: true, pluginId: 'cells', pluginVersion: '1.0.0', keywords: ['细胞'] },
    handler: async () => ({ ok: true }),
  };
  const active = createToolCatalog([tool], [], 0);
  const result = await active.find((tool) => tool.name === 'manage_tools')!.handler({ action: 'search', query: '细胞' }, {} as ToolContext);
  assert.equal((result.data as { tools: ToolDef[] }).tools[0].discovery?.pluginId, 'cells');
  const snapshot = () =>
    JSON.stringify(createToolCatalog([tool], [], 0).map(({ name, description, parameters }) => ({ name, description, parameters })));
  assert.equal(snapshot(), snapshot());
});

test('任务能力索引按意图发现、稳定去重并只加载胜出插件工具', async () => {
  const capability = (tools: string[]) => ({
    id: 'document.read',
    name: '阅读文件',
    description: '阅读 PDF 并定位来源',
    tools,
    aliases: ['PDF', '来源'],
    inputs: ['pdf'],
    outputs: ['source-anchor'],
    risk: 'low' as const,
    sideEffect: 'read' as const,
  });
  const tool = (name: string, pluginId: string): ToolDef => ({
    name,
    description: '读取 PDF',
    version: '3.0.0',
    permissions: ['workspace.read'],
    sideEffect: 'read',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    handler: async () => ({ ok: true }),
    discovery: { initial: false, pluginId, pluginVersion: '1.0.0', capabilities: [capability([name])] },
  });
  const a = tool('read_pdf_a', 'alpha');
  const z = tool('read_pdf_z', 'zeta');
  const filler = Array.from({ length: 14 }, (_, index) => ({ ...tool(`filler_${index}`, `p${index}`), discovery: {} }));
  const catalog = createToolCatalog([a, z, ...filler], [], 1);
  const manage = catalog.find((item) => item.name === 'manage_tools')!;
  const found = await manage.handler({ action: 'search', query: 'PDF 来源' }, {} as ToolContext);
  const entries = (found.data as { capabilities: { id: string; tools: string[] }[] }).capabilities;
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.id, 'document.read');
  assert.deepEqual(entries[0]?.tools, ['read_pdf_a']);
  assert.deepEqual(capabilityConflicts(catalog), [{ capabilityId: 'document.read', shadowedBy: 'alpha' }]);
  await manage.handler({ action: 'enable', names: ['document.read'] }, {} as ToolContext);
  assert.deepEqual(selectedCapabilityNames(catalog), ['document.read']);
  assert.equal(catalogToolEnabled(catalog, 'read_pdf_a'), true);
  assert.equal(
    catalog.some((item) => item.name === 'read_pdf_a'),
    false,
  );
  assert.equal(catalogToolEnabled(catalog, 'read_pdf_z'), false);
  assert.equal(
    catalog.some((item) => item.name === 'read_pdf_z'),
    false,
  );
  const second = createToolCatalog([z, ...filler, a], [], 1);
  assert.equal(
    second.some((item) => item.name === 'read_pdf_a'),
    false,
  );
});

test('one capability composed from multiple tools is not reported as an internal conflict', () => {
  const descriptor = {
    id: 'automation',
    name: '任务自动化',
    description: '管理自动化',
    tools: ['automation_cancel', 'automation_create'],
    aliases: ['自动化'],
    inputs: ['prompt'],
    outputs: ['run'],
    risk: 'medium' as const,
    sideEffect: 'external' as const,
  };
  const tool = (name: string): ToolDef => ({
    name,
    description: name,
    version: '3.0.0',
    permissions: [],
    sideEffect: 'write',
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    handler: async () => ({ ok: true }),
    discovery: { initial: false, capabilities: [descriptor] },
  });
  const active = createToolCatalog([tool('automation_cancel'), tool('automation_create')], [], 1);
  assert.deepEqual(capabilityConflicts(active), []);
});

test('capability discovery matches its name inside a natural-language action phrase', async () => {
  const descriptor = {
    id: 'personal.items',
    name: '个人事项',
    description: '记录、改期、完成和查询个人任务与计划。',
    tools: ['item_create'],
    aliases: ['待办', '任务', '提醒我'],
    inputs: ['title'],
    outputs: ['item'],
    risk: 'low' as const,
    sideEffect: 'write' as const,
  };
  const tool = {
    name: 'item_create',
    description: '创建个人事项',
    version: '3.0.0',
    permissions: ['workspace.write'],
    sideEffect: 'write' as const,
    parameters: { type: 'object' },
    outputSchema: { type: 'object' },
    handler: async () => ({ ok: true }),
    discovery: { initial: false, pluginId: 'todo', capabilities: [descriptor] },
  } satisfies ToolDef;
  const active = createToolCatalog([tool], [], 1);
  const result = await active
    .find((item) => item.name === 'manage_tools')!
    .handler(
      {
        action: 'search',
        query: '记录个人事项 日历 日程 保存事件',
      },
      {} as ToolContext,
    );
  const rows = (result.data as { capabilities: { id: string }[] }).capabilities;
  assert.deepEqual(
    rows.map((row) => row.id),
    ['personal.items'],
  );
});

test('cross-plugin capability conflicts are reported once per competing owner', () => {
  const makeOwner = (pluginId: string, names: string[]) => {
    const descriptor = {
      id: 'document.read',
      name: '读取文档',
      description: '读取文档',
      tools: names,
      aliases: ['文件'],
      inputs: ['pdf'],
      outputs: ['text'],
      risk: 'low' as const,
      sideEffect: 'read' as const,
    };
    return names.map(
      (name) =>
        ({
          name,
          description: name,
          version: '3.0.0',
          permissions: ['workspace.read'],
          sideEffect: 'read' as const,
          parameters: { type: 'object' },
          outputSchema: { type: 'object' },
          handler: async () => ({ ok: true }),
          discovery: { initial: false, pluginId, capabilities: [descriptor] },
        }) satisfies ToolDef,
    );
  };
  const active = createToolCatalog(
    [...makeOwner('alpha', ['alpha_read', 'alpha_extract']), ...makeOwner('zeta', ['zeta_read', 'zeta_extract'])],
    [],
    1,
  );
  assert.deepEqual(capabilityConflicts(active), [{ capabilityId: 'document.read', shadowedBy: 'alpha' }]);
});

test('authorized file observations bypass discovery even when manager schemas exhaust the budget', () => {
  const names = ['list_dir', 'glob', 'grep', 'read_file'];
  const tools: ToolDef[] = [...names, 'read_document_content', 'other'].map((name) => ({
    name,
    description: name,
    version: '1.0.0',
    permissions: [],
    parameters: {},
    outputSchema: {},
    sideEffect: 'read',
    handler: async () => ({ ok: true }),
  }));
  const active = createToolCatalog(tools, [], 1);
  for (const name of names) assert.ok(active.some((tool) => tool.name === name));
  // 文档读取已从"常驻观察工具"降为按需：不在默认面，也不靠 OBSERVATION 直通
  assert.equal(
    active.some((tool) => tool.name === 'read_document_content'),
    false,
  );
  assert.equal(
    active.some((tool) => tool.name === 'other'),
    false,
  );
  assert.equal(
    createToolCatalog(
      tools.filter((tool) => tool.name !== 'grep'),
      [],
      1,
    ).some((tool) => tool.name === 'grep'),
    false,
  );
});

test('默认模型面保持 8 个原语，新增常驻工具必须先改预算文档', () => {
  assert.deepEqual(DEFAULT_SURFACE, [
    'delete_file',
    'edit_file',
    'glob',
    'grep',
    'list_dir',
    'powershell_execute',
    'read_file',
    'write_file',
  ]);
  assert.ok(DEFAULT_SURFACE.length <= 8, '默认面扩容须同步 docs/CAPABILITY-BUDGET.md 并走 ADR');
});

test('默认面总数锁在 10：8 原语 + recall + 单一管理器', () => {
  const make = (name: string, description = name): ToolDef => ({
    name,
    description,
    version: '1.0.0',
    permissions: [],
    parameters: { type: 'object' },
    outputSchema: {},
    sideEffect: 'read',
    handler: async () => ({ ok: true }),
  });
  const tools = [
    ...DEFAULT_SURFACE.map((name) => make(name)),
    make('recall_tool_result'),
    ...Array.from({ length: 12 }, (_, index) => make(`filler_${index}`, 'x'.repeat(5000))),
  ];
  assert.deepEqual(
    createToolCatalog(tools, [], 4096)
      .map((tool) => tool.name)
      .sort(),
    [...DEFAULT_SURFACE, 'manage_tools', 'recall_tool_result'].sort(),
  );
});

test('默认模型面只保留 shell + 文件原语，其余能力靠 discovery 加载', () => {
  const make = (name: string, description = name): ToolDef => ({
    name,
    description,
    version: '1.0.0',
    permissions: [],
    parameters: { type: 'object' },
    outputSchema: {},
    sideEffect: 'read',
    handler: async () => ({ ok: true }),
  });
  const surface = [...DEFAULT_SURFACE];
  const specialized = ['web_search', 'browser_open', 'memory_recall', 'mcp_status'];
  // 专用工具体量大，保证总 schema 超过预算 → 走 discovery 分支而不是「全量直通」
  const tools = [...surface.map((name) => make(name)), ...specialized.map((name) => make(name, 'x'.repeat(8000)))];
  const active = createToolCatalog(tools, [], 4096);
  const activeNames = active.map((tool) => tool.name);
  for (const name of surface) assert.ok(activeNames.includes(name), `${name} 应在默认面`);
  for (const name of specialized) assert.equal(activeNames.includes(name), false, `${name} 不应常驻`);
  // 专用工具仍可通过 manage_tools 找回，说明是收口而非删除能力
  assert.ok(activeNames.includes('manage_tools'));
});
