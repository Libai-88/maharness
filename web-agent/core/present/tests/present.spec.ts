import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ToolContext } from '../../../kernel/plugin-api';
import { estimateTokens } from '../../../kernel/tokens';
import { compileRecipe } from '../compile';
import { createPresentViewTool } from '../tool';
import { RECIPES, RECIPE_IDS } from '../recipes';
import { validateViewPayload } from '../validate';

function page(id: string, data: unknown) {
  const content = JSON.stringify({ ok: true, data });
  return { id, content, length: content.length, offset: 0, truncated: false };
}

function context(results?: {
  read?: (id: string) => ReturnType<typeof page> | undefined;
  latest?: (name: string) => ReturnType<typeof page> | undefined;
}) {
  return { results } as unknown as ToolContext;
}

async function render(args: Parameters<NonNullable<ReturnType<typeof createPresentViewTool>['handler']>>[0], ctx = context()) {
  const tool = createPresentViewTool();
  if (!tool.handler) throw new Error('present_view 缺少 handler');
  return tool.handler(args as never, ctx);
}

test('8 个 recipe 都能编译并通过服务端校验', () => {
  assert.equal(RECIPES.length, 8);
  assert.deepEqual([...RECIPE_IDS], ['dashboard', 'compare', 'timeline', 'review', 'chart', 'sources', 'plan', 'form']);
  for (const recipe of RECIPES) {
    const form = recipe.id === 'form';
    const compiled = compileRecipe(recipe.id, {
      title: recipe.name,
      ...(form ? { fields: [{ name: 'scope', type: 'text' }], actionId: 'submit' } : { items: [{ title: '一项' }] }),
    });
    const issues = validateViewPayload({
      v: 1,
      spec: compiled.spec,
      ...(form ? { actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '提交范围' }] } : {}),
      meta: { generatedBy: 'tool', createdAt: Date.now() },
    });
    assert.deepEqual(issues, [], `${recipe.id} 不应有校验问题`);
  }
});

test('模型面 schema 保持在 250 token 以内', () => {
  const tool = createPresentViewTool();
  const tokens = estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  assert.ok(tokens <= 250, `present_view schema 为 ${tokens} token，超出 250 预算`);
});

test('resident 开关只改暴露方式：默认发现式，常驻时首轮可见', () => {
  const discovered = createPresentViewTool();
  assert.equal(discovered.discovery?.onDemand, true);
  assert.equal(discovered.discovery?.initial, false);

  const resident = createPresentViewTool(true);
  assert.equal(resident.discovery?.onDemand, false);
  assert.equal(resident.discovery?.initial, true);
  const tokens = estimateTokens(
    JSON.stringify({ name: resident.name, description: resident.description, parameters: resident.parameters }),
  );
  assert.ok(tokens <= 250, `常驻版 schema 仍应 ≤250 token，实际 ${tokens}`);
});

test('catalog 返回版式说明，不生成视图', async () => {
  const result = await render({ action: 'catalog' });
  assert.equal(result.ok, true);
  assert.equal(result.view, undefined);
  assert.match(String((result.data as { catalog?: string }).catalog), /dashboard/);
});

test('dashboard 可用字面量渲染；view 只放在结果顶层', async () => {
  const result = await render({
    action: 'render',
    recipe: 'dashboard',
    data: { title: '今天', metrics: [{ key: '完成任务', value: '3' }] },
  });
  assert.equal(result.ok, true);
  assert.equal((result.data as { elements: number }).elements > 0, true);
  assert.equal((result.view as { v: number }).v, 1);
  assert.equal((result.view as { spec: { root: string } }).spec.root, 'root');
});

test('自定义 spec 失效时使用通过校验的 recipe，同时校验原动作', async () => {
  const args = {
    action: 'render',
    recipe: 'compare',
    data: { title: '方案对比', columns: ['选项'], rows: [['保留']] },
  };
  for (const spec of [{}, { root: 'root', elements: { root: { type: 'Iframe' } } }]) {
    const result = await render({ ...args, spec });
    assert.equal(result.ok, true);
    assert.equal((result.data as { recipe: string }).recipe, 'compare');
    assert.deepEqual(validateViewPayload(result.view), []);
  }
  const unsafe = await render({
    ...args,
    spec: {},
    actions: [{ id: 'unsafe', kind: 'open', label: '打开', url: 'javascript:alert(1)' }],
  });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.view, undefined);
});

test('sources 按 tool_call_id 回读，state 根是 source key', async () => {
  const result = await render(
    {
      action: 'render',
      recipe: 'dashboard',
      sources: { workbench: 'call-1' },
      data: { title: '工作台', metrics: { $state: '/workbench/metrics' } },
    },
    context({ read: (id) => (id === 'call-1' ? page('call-1', { metrics: [{ key: '待办', value: '4' }] }) : undefined) }),
  );
  assert.equal(result.ok, true);
  const view = result.view as { state?: { workbench?: unknown }; meta: { sourceToolCallId?: string } };
  assert.deepEqual(view.state?.workbench, { metrics: [{ key: '待办', value: '4' }] });
  assert.equal(view.meta.sourceToolCallId, 'call-1');
});

test('sources 的 name 回退使用当前 run 最近一次成功结果', async () => {
  const result = await render(
    {
      action: 'render',
      recipe: 'sources',
      sources: { search: { name: 'web_search' } },
      data: { title: '来源', items: { $state: '/search/results' } },
    },
    context({
      latest: (name) => (name === 'web_search' ? page('call-9', { results: [{ title: 'A', href: 'https://example.com' }] }) : undefined),
    }),
  );
  assert.equal(result.ok, true);
  assert.equal((result.view as { meta: { sourceToolCallId?: string } }).meta.sourceToolCallId, 'call-9');
});

test('未知 source / 未知组件 / 不安全 open 都不会产出 view', async () => {
  const missing = await render({ action: 'render', recipe: 'dashboard', sources: { x: 'missing' }, data: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.view, undefined);

  const unknown = await render({
    action: 'render',
    spec: { root: 'root', elements: { root: { type: 'Iframe', props: { src: 'https://example.com' } } } },
    data: {},
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.view, undefined);

  const unsafe = await render({
    action: 'render',
    recipe: 'sources',
    data: { items: [{ title: 'x' }] },
    actions: [{ id: 'open', kind: 'open', label: '打开', url: 'javascript:alert(1)' }],
  });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.view, undefined);
});

test('prompt 动作超过 2000 字会被服务端拦下', async () => {
  const result = await render({
    action: 'render',
    recipe: 'dashboard',
    data: {},
    actions: [{ id: 'long', kind: 'prompt', label: '太长', text: 'a'.repeat(2001) }],
  });
  assert.equal(result.ok, false);
  assert.match(String(result.error), /prompt_too_long/);
});

test('form 不传 actions 时自动补 prompt 提交动作', async () => {
  const auto = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'text' }], actionId: 'submit' },
  });
  assert.equal(auto.ok, true, String(auto.error));
  const view = auto.view as {
    actions?: { id: string; kind: string; label: string; text: string }[];
    spec: { elements: Record<string, { props?: { action?: string } }> };
  };
  const action = view.actions?.find((item) => item.id === 'submit');
  assert.equal(action?.kind, 'prompt');
  assert.equal(action?.label, '提交');
  assert.ok(action?.text);
  assert.equal(view.spec.elements.form?.props?.action, 'submit');

  const custom = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'text' }], actionId: 'submit' },
    actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '按这个范围继续' }],
  });
  assert.equal(custom.ok, true);
  assert.equal((custom.view as { actions?: unknown[] }).actions?.length, 1);

  const renamed = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'text' }], actionId: 'go' },
    actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '继续' }],
  });
  assert.equal(renamed.ok, true, String(renamed.error));
  assert.ok((renamed.view as { actions?: { id: string }[] }).actions?.some((item) => item.id === 'go'));
});

test('绑定字段的表单自动补 prompt 动作，正文组件不能承载子节点', async () => {
  const ctx = context({ read: (id) => page(id, { fields: [{ name: 'scope', type: 'text' }] }) });
  const form = {
    action: 'render' as const,
    recipe: 'form' as const,
    data: { fields: { $state: '/input/fields' } },
    sources: { input: 'receipt' },
  };
  const auto = await render(form, ctx);
  assert.equal(auto.ok, true, String(auto.error));
  assert.ok((auto.view as { actions?: { kind: string }[] }).actions?.some((item) => item.kind === 'prompt'));
  const valid = await render(
    {
      ...form,
      data: { ...form.data, actionId: 'submit' },
      actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '确认范围' }],
    },
    ctx,
  );
  assert.equal(valid.ok, true, String(valid.error));

  const leaf = await render({
    action: 'render',
    spec: { root: 'text', elements: { text: { type: 'Text', children: ['child'] }, child: { type: 'Text' } } },
  });
  assert.match(String(leaf.error), /unexpected_children/);
});

test('sources 字符串直接写工具名时回退到最近一次成功结果', async () => {
  const ctx = {
    results: {
      read: () => undefined,
      latest: (name: string) => (name === 'list_dir' ? page('call-7', { items: [{ title: 'a.ts' }] }) : undefined),
      recent: () => [{ id: 'call-7', name: 'list_dir' }],
    },
  } as unknown as ToolContext;
  const result = await render(
    { action: 'render', recipe: 'plan', sources: { files: 'list_dir' }, data: { items: { $state: '/files/items' } } },
    ctx,
  );
  assert.equal(result.ok, true, String(result.error));
  assert.equal((result.view as { meta: { sourceToolCallId?: string } }).meta.sourceToolCallId, 'call-7');
});

test('找不到 source 时错误给出可用调用与 {name} 写法', async () => {
  const ctx = {
    results: {
      read: () => undefined,
      latest: () => undefined,
      recent: () => [{ id: 'call_abc', name: 'web_search' }],
    },
  } as unknown as ToolContext;
  const missing = await render(
    { action: 'render', recipe: 'plan', sources: { s: 'call_x' }, data: { items: { $state: '/s/items' } } },
    ctx,
  );
  assert.equal(missing.ok, false);
  const error = String(missing.error);
  assert.match(error, /\{"name":"工具名"\}/);
  assert.match(error, /call_abc（web_search）/);
});

test('归一化：metrics/progress 的常见变体被修正并返回 notes', async () => {
  const result = await render({
    action: 'render',
    recipe: 'dashboard',
    data: {
      title: '总览',
      metrics: {
        items: [
          { name: '文件数', count: 12 },
          { key: '状态', detail: '正常' },
        ],
      },
      progress: [
        { title: '任务 A', percent: 60 },
        { label: '任务 B', value: 1, total: 2 },
      ],
    },
  });
  assert.equal(result.ok, true, String(result.error));
  const data = result.data as { notes?: string[] };
  assert.ok(data.notes?.some((note) => note.includes('metrics')));
  const spec = result.view as { spec: { elements: Record<string, { type: string; props?: Record<string, unknown> }> } };
  assert.deepEqual(spec.spec.elements.metrics?.props?.items, [
    { label: '文件数', value: 12 },
    { label: '状态', value: '正常' },
  ]);
  assert.equal(spec.spec.elements['progress-0']?.type, 'Progress');
  assert.equal(spec.spec.elements['progress-0']?.props?.label, '任务 A');
  assert.equal(spec.spec.elements['progress-0']?.props?.value, 60);
});

test('语义校验：空 metrics / 列数不齐 / select 缺 options 给出人话错误', async () => {
  const badMetrics = await render({ action: 'render', recipe: 'dashboard', data: { title: '空', metrics: { a: 1 } } });
  assert.equal(badMetrics.ok, false);
  assert.equal(badMetrics.view, undefined);
  assert.match(String(badMetrics.error), /bad_metrics/);
  assert.match(String(badMetrics.error), /label/);

  const badRows = await render({ action: 'render', recipe: 'compare', data: { columns: ['A', 'B'], rows: [['1']] } });
  assert.equal(badRows.ok, false);
  assert.match(String(badRows.error), /bad_rows/);

  const badField = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'select' }] },
  });
  assert.equal(badField.ok, false);
  assert.match(String(badField.error), /bad_field_options/);
});

test('校验错误保留 code 并补充 state 根键提示', async () => {
  const ctx = context({ read: (id) => page(id, { results: [] }) });
  const result = await render(
    { action: 'render', recipe: 'sources', sources: { search: 'call-1' }, data: { items: { $state: '/serch/results' } } },
    ctx,
  );
  assert.equal(result.ok, false);
  const error = String(result.error);
  assert.match(error, /unknown_state_path/);
  assert.match(error, /当前 sources 键只有 \[search\]/);
});

test('catalog 支持传 recipe 返回可复制示例（含 form actions）', async () => {
  const form = await render({ action: 'catalog', recipe: 'form' });
  assert.equal(form.ok, true);
  const data = form.data as { examples?: { form?: { data?: Record<string, unknown>; actions?: unknown[] } }; recipes?: unknown[] };
  assert.ok(data.examples?.form?.data && data.examples.form.actions?.length);
  assert.equal(data.recipes?.length, 1);

  const bad = await render({ action: 'catalog', recipe: 'nope' as never });
  assert.equal(bad.ok, false);
  assert.match(String(bad.error), /dashboard/);
});
