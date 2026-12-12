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

test('form 的 action 引用必须在 actions 里', async () => {
  const missing = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'text' }], actionId: 'submit' },
  });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /unknown_action_ref/);

  const ok = await render({
    action: 'render',
    recipe: 'form',
    data: { fields: [{ name: 'scope', label: '范围', type: 'text' }], actionId: 'submit' },
    actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '按这个范围继续' }],
  });
  assert.equal(ok.ok, true);
});

test('绑定字段的表单必须引用 prompt，正文组件不能承载子节点', async () => {
  const ctx = context({ read: (id) => page(id, { fields: [{ name: 'scope', type: 'text' }] }) });
  const form = { action: 'render', recipe: 'form', data: { fields: { $state: '/input/fields' } }, sources: { input: 'receipt' } };
  const missing = await render(form, ctx);
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /form_requires_action/);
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
