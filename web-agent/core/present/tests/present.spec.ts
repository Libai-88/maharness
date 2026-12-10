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
    const compiled = compileRecipe(recipe.id, { title: recipe.name, items: [{ title: '一项' }] });
    const issues = validateViewPayload({
      v: 1,
      spec: compiled.spec,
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
