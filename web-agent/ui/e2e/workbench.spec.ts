import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const today = new Date().toISOString().slice(0, 10);
const state = {
  v: 1,
  tasks: [
    {
      id: 'task-a',
      title: '整理界面',
      prio: 2,
      due: today,
      start: '',
      done: false,
      pid: 'proj-a',
      createdAt: 1,
      updatedAt: 1,
      doneAt: null,
      rolls: 0,
      repeat: '',
      pomo: 1,
      subs: [{ t: '核对列宽', d: false }],
      tags: ['设计'],
      link: '',
      note: '',
      status: 'doing',
      est: 2,
    },
  ],
  notes: [{ id: 'note-a', text: '把复盘做成图', tags: ['方法'], createdAt: 1, updatedAt: 1, _s: true }],
  projects: [{ id: 'proj-a', name: '界面重构', stage: '收尾', next: '跑验收', blocker: '', status: 'active', updatedAt: 1 }],
  diary: { [today]: '交付工作台' },
  diaryTs: { [today]: 1 },
  tomb: {},
  bin: [],
  meta: { sample: false, itemsAtExport: 0, lastExport: null, lastOpen: today, created: 1, pomoLog: { [today]: 1 } },
};

async function setup(page: Page, { theme = 'light', lang = 'zh', width = 1440, data = state } = {}) {
  await page.setViewportSize({ width, height: 900 });
  let snapshot = { revision: 1, data: structuredClone(data) };
  await page.route('**/api/plugins/workbench/wb/data', (route) => {
    if (route.request().method() === 'PUT') {
      const incoming = route.request().postDataJSON();
      if (incoming.revision !== snapshot.revision) return route.fulfill({ status: 409, json: { error: '工作台已变化' } });
      snapshot = { revision: snapshot.revision + 1, data: incoming.data };
    }
    return route.fulfill({ json: snapshot });
  });
  await page.addInitScript(
    ({ theme }) => {
      localStorage.setItem('maharness-theme', theme);
      localStorage.setItem('maharness-brand', 'moss');
    },
    { theme },
  );
  await page.goto(lang === 'en' ? '/workbench.html?lang=en' : '/workbench.html');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await expect(page.getByTestId('workbench-view')).toBeVisible();
  await expect(page.getByRole('button', { name: '应用存储', exact: true })).toBeVisible();
  return () => snapshot.data;
}

async function checkAccessibility(page: Page) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[] }> };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('工作台记录、搜索、撤销和导入导出可用', async ({ page }) => {
  const saved = await setup(page);
  await expect(page.getByText('示例数据', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '任务', exact: true }).click();
  await expect(page.getByTestId('workbench-task')).toContainText('整理界面');
  await page.getByLabel('快速添加任务').fill('验收工作台 明天 !1 #界面重构 ~2');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByTestId('workbench-task').first()).toContainText('验收工作台');
  await page.getByRole('combobox', { name: '排序' }).click();
  await page.getByRole('option', { name: '按优先级', exact: true }).click();
  await expect(page.getByTestId('workbench-task').first()).toContainText('P1');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('workbench-task').filter({ hasText: '验收工作台' })).toHaveCount(0);
  await page.getByRole('button', { name: '复盘', exact: true }).click();
  await expect(page.getByRole('table')).toContainText('界面重构');
  await page.getByRole('button', { name: '复制报告' }).click();
  await expect(page.locator('[data-sonner-toast]')).toContainText('报告已复制');
  await page.getByRole('button', { name: '数据与备份', exact: true }).click();
  await expect(page.getByTestId('workbench-view')).toContainText('数据保存于应用存储');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  await expect.poll(() => saved().meta.lastExport).toBeTruthy();
  await checkAccessibility(page);
});

const blockedState = structuredClone(state);
blockedState.tasks = [
  { ...blockedState.tasks[0], id: 'task-blocker', title: '准备素材', status: 'todo', subs: [] },
  { ...blockedState.tasks[0], id: 'task-dependent', title: '整理依赖', blockedBy: ['task-blocker'], subs: [] },
];

test('任务前置依赖阻止完成，前置完成后恢复并可在编辑中查看', async ({ page }) => {
  const saved = await setup(page, { data: blockedState });
  await page.getByRole('button', { name: '任务', exact: true }).click();
  const blockerRow = page.getByTestId('workbench-task').filter({ hasText: '准备素材' });
  const dependentRow = page.getByTestId('workbench-task').filter({ hasText: '整理依赖' });
  await expect(dependentRow).toHaveAttribute('data-blocked', 'true');
  await expect(dependentRow.getByTestId('workbench-blocked-badge')).toContainText('阻塞 · 等 1');
  await expect(dependentRow.getByRole('checkbox', { name: '已阻塞 整理依赖' })).toBeDisabled();
  await dependentRow.getByRole('button', { name: '整理依赖', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('前置任务（最多 8 个）')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: '准备素材' })).toBeChecked();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await blockerRow.getByRole('checkbox', { name: '完成 准备素材' }).click();
  await expect(dependentRow).toHaveAttribute('data-blocked', 'false');
  await expect(dependentRow.getByTestId('workbench-blocked-badge')).toHaveCount(0);
  const enabledCheck = dependentRow.getByRole('checkbox', { name: '完成 整理依赖' });
  await expect(enabledCheck).toBeEnabled();
  await enabledCheck.click();
  await expect.poll(() => saved().tasks.find((task) => task.id === 'task-dependent')?.done).toBe(true);
  await checkAccessibility(page);
});

test('全局搜索、快捷键、双语和响应式布局可用', async ({ page }, testInfo) => {
  await setup(page, { lang: 'en' });
  await expect(page.getByTestId('workbench-view').getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search tasks, projects or notes…').fill('整理');
  await page.getByRole('option', { name: /整理界面/ }).click();
  await expect(page.getByRole('combobox', { name: 'Project' })).toContainText('界面重构');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Alt+3');
  await expect(page.getByTestId('workbench-view').getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await page.keyboard.press('n');
  await expect(page.getByLabel('Title')).toBeVisible();
  await page.keyboard.press('Escape');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('english.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByRole('button', { name: 'Toggle navigation' })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('mobile.png') });
});

test('浏览器历史数据经确认导入应用存储，原备份保留', async ({ page }) => {
  const saved = await setup(page);
  const incoming = { ...structuredClone(state), tasks: [{ ...state.tasks[0], id: 'legacy-extra', title: '浏览器历史事项' }] };
  await page.evaluate((data) => localStorage.setItem('pd_workbench_v1', JSON.stringify(data)), incoming);
  await page.getByRole('button', { name: '数据与备份', exact: true }).click();
  await page.getByRole('button', { name: '导入浏览器历史', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('1 个事项');
  expect(saved().tasks.some((task) => task.id === 'legacy-extra')).toBe(false);
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await expect.poll(() => saved().tasks.some((task) => task.id === 'legacy-extra')).toBeTruthy();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pd_workbench_v1')!).tasks[0].title)).toBe('浏览器历史事项');
  await checkAccessibility(page);
});

for (const theme of ['light', 'dark']) {
  test(`${theme} 工作台布局与可访问性`, async ({ page }, testInfo) => {
    await setup(page, { theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByTestId('workbench-task')).toContainText('整理界面');
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`${theme}.png`) });
  });
}

test('键盘完成阻塞任务、Enter 打开编辑器与 Escape 关闭', async ({ page }) => {
  const saved = await setup(page, { data: blockedState });
  await page.getByRole('button', { name: '任务', exact: true }).click();
  const blockerRow = page.getByTestId('workbench-task').filter({ hasText: '准备素材' });
  const dependentRow = page.getByTestId('workbench-task').filter({ hasText: '整理依赖' });
  const blockedCheck = dependentRow.getByRole('checkbox', { name: '已阻塞 整理依赖' });
  await expect(blockedCheck).toBeDisabled();
  await blockedCheck.focus();
  await page.keyboard.press('Space');
  await expect(blockedCheck).not.toBeChecked();
  const titleButton = dependentRow.getByRole('button', { name: '整理依赖', exact: true });
  await titleButton.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: '准备素材' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const blockerCheck = blockerRow.getByRole('checkbox', { name: '完成 准备素材' });
  await blockerCheck.focus();
  await page.keyboard.press('Space');
  await expect.poll(() => saved().tasks.find((task) => task.id === 'task-blocker')?.done).toBe(true);
  await expect(dependentRow).toHaveAttribute('data-blocked', 'false');
  const enabledCheck = dependentRow.getByRole('checkbox', { name: '完成 整理依赖' });
  await expect(enabledCheck).toBeEnabled();
  await enabledCheck.focus();
  await page.keyboard.press('Space');
  await expect.poll(() => saved().tasks.find((task) => task.id === 'task-dependent')?.done).toBe(true);
  await checkAccessibility(page);
});

test('JSON 导出保留 blockedBy，导入合并后依赖仍生效', async ({ page }) => {
  const saved = await setup(page, { data: blockedState });
  await page.getByRole('button', { name: '数据与备份', exact: true }).click();
  await page.evaluate(() => {
    const store = window as unknown as { __wbExports?: string[] };
    store.__wbExports = [];
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((text) => store.__wbExports?.push(text));
      return original(blob);
    };
  });
  await page.getByRole('button', { name: '导出 JSON' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __wbExports?: string[] }).__wbExports?.length ?? 0))
    .toBeGreaterThan(0);
  const exported = JSON.parse(await page.evaluate(() => (window as unknown as { __wbExports?: string[] }).__wbExports?.[0] ?? '{}')) as {
    tasks: { id: string; blockedBy?: string[] }[];
  };
  expect(exported.tasks.find((task) => task.id === 'task-dependent')?.blockedBy).toEqual(['task-blocker']);
  const incoming = {
    ...structuredClone(blockedState),
    tasks: [
      ...structuredClone(blockedState.tasks),
      { ...structuredClone(blockedState.tasks[1]), id: 'task-imported', title: '导入依赖任务', blockedBy: ['task-blocker'], updatedAt: 99 },
    ],
  };
  await page.locator('#workbench-import').setInputFiles({
    name: 'workbench-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(incoming)),
  });
  await expect(page.locator('[data-sonner-toast]')).toContainText('导入完成');
  await expect.poll(() => saved().tasks.some((task) => task.id === 'task-imported' && task.blockedBy?.[0] === 'task-blocker')).toBe(true);
  await page.getByRole('button', { name: '任务', exact: true }).click();
  const importedRow = page.getByTestId('workbench-task').filter({ hasText: '导入依赖任务' });
  await expect(importedRow).toHaveAttribute('data-blocked', 'true');
  await expect(importedRow.getByTestId('workbench-blocked-badge')).toContainText('阻塞 · 等 1');
  await checkAccessibility(page);
});
