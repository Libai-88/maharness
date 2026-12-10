import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECIPE_IDS } from '../core/present';
import { GENUI_DISCOVERY_CASES, GENUI_EVAL_CASES } from './genui-cases';

test('P2 种子评测覆盖全部 8 个 recipe，且 prompt 不直接点名工具', () => {
  assert.equal(GENUI_EVAL_CASES.length, RECIPE_IDS.length);
  assert.equal(new Set(GENUI_EVAL_CASES.map((item) => item.recipe)).size, RECIPE_IDS.length);
  for (const recipe of RECIPE_IDS) {
    const testCase = GENUI_EVAL_CASES.find((item) => item.recipe === recipe);
    assert.ok(testCase, `${recipe} 缺少评测任务`);
    assert.doesNotMatch(testCase.prompt, /present_view/i);
  }
});

test('P2.1 发现率集固定 30 条，6 类各 5 条，覆盖 8 recipe', () => {
  assert.equal(GENUI_DISCOVERY_CASES.length, 30);
  const categories = new Map<string, number>();
  for (const item of GENUI_DISCOVERY_CASES) {
    categories.set(item.category, (categories.get(item.category) ?? 0) + 1);
    assert.doesNotMatch(item.prompt, /present_view/i);
    assert.doesNotMatch(item.context, /present_view/i);
    assert.ok(item.context.trim().length >= 20, `${item.id} 缺少可执行上下文`);
    assert.ok(item.id.trim());
  }
  assert.deepEqual(
    [...categories.entries()].map(([, count]) => count),
    [5, 5, 5, 5, 5, 5],
  );
  assert.equal(new Set(GENUI_DISCOVERY_CASES.map((item) => item.expectedRecipe).filter(Boolean)).size, RECIPE_IDS.length);
  assert.equal(new Set(GENUI_DISCOVERY_CASES.map((item) => item.id)).size, 30);
});
