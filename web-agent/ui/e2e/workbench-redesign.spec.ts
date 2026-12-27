import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const day = (offset = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const now = new Date();
const today = day(0);
const yesterday = day(-1);
const twoDaysAgo = day(-2);
const tomorrow = day(1);
const dayAfter = day(2);
const weekStartOffset = -((now.getDay() + 6) % 7);
const weekStart = day(weekStartOffset);
const weekMid = day(Math.min(weekStartOffset + 2, 0));
const createdStamp = Date.now() - 4 * 86400000;
const doneStamp = new Date(`${today}T12:00:00`).getTime();

const tasks = [
  {
    id: 't1',
    title: '核对工作台五项读数',
    prio: 1,
    due: today,
    start: '',
    done: false,
    pid: 'p1',
    createdAt: createdStamp,
    updatedAt: 1,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 1,
    subs: [
      { t: '逾期项归位', d: true },
      { t: '检查番茄读数', d: false },
    ],
    tags: ['设计', '读数'],
    link: '',
    note: '把读数轨里的每个数字都对回原始记录。',
    status: 'doing',
    est: 2,
  },
  {
    id: 't2',
    title: '整理本周复盘数据',
    prio: 2,
    due: yesterday,
    start: '',
    done: false,
    pid: 'p1',
    createdAt: createdStamp,
    updatedAt: 2,
    doneAt: null,
    rolls: 1,
    repeat: '',
    pomo: 2,
    subs: [],
    tags: ['复盘'],
    link: '',
    note: '',
    status: 'todo',
    est: 1,
  },
  {
    id: 't3',
    title: '补写项目阻塞原因',
    prio: 1,
    due: '',
    start: '',
    done: false,
    pid: 'p2',
    createdAt: createdStamp,
    updatedAt: 3,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 0,
    subs: [],
    tags: ['项目'],
    link: '',
    note: '等待接口字段确认。',
    status: 'blocked',
    est: 1,
  },
  {
    id: 't4',
    title: '画任务时间轴草图',
    prio: 3,
    due: tomorrow,
    start: '',
    done: false,
    pid: 'p1',
    createdAt: createdStamp,
    updatedAt: 4,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 0,
    subs: [],
    tags: ['设计'],
    link: '',
    note: '',
    status: 'doing',
    est: 1,
  },
  {
    id: 't5',
    title: '给灵感便签分类',
    prio: 4,
    due: dayAfter,
    start: '',
    done: false,
    pid: '',
    createdAt: createdStamp,
    updatedAt: 5,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 0,
    subs: [],
    tags: ['方法'],
    link: '',
    note: '',
    status: 'todo',
    est: 0,
  },
  {
    id: 't6',
    title: '验收待办手账',
    prio: 2,
    due: today,
    start: '',
    done: true,
    pid: 'p3',
    createdAt: createdStamp,
    updatedAt: 6,
    doneAt: doneStamp,
    rolls: 0,
    repeat: '',
    pomo: 1,
    subs: [],
    tags: [],
    link: '',
    note: '',
    status: 'done',
    est: 1,
  },
  {
    id: 't7',
    title: '备份十二月数据',
    prio: 3,
    due: '',
    start: '',
    done: false,
    pid: 'p4',
    createdAt: createdStamp,
    updatedAt: 7,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 0,
    subs: [],
    tags: ['数据'],
    link: '',
    note: '',
    status: 'wait',
    est: 1,
  },
  {
    id: 't8',
    title: '整理本月归档清单',
    prio: 2,
    due: today,
    start: '',
    done: false,
    pid: 'p4',
    createdAt: createdStamp,
    updatedAt: 8,
    doneAt: null,
    rolls: 0,
    repeat: '',
    pomo: 1,
    subs: [],
    tags: ['数据', '复盘'],
    link: '',
    note: '',
    status: 'todo',
    est: 11,
  },
];

const state = {
  v: 1,
  tasks,
  notes: [
    {
      id: 'n1',
      text: '读数轨第一格要留给真正会变的数字，不要用装饰性的进度条。',
      tags: ['方法', '设计'],
      createdAt: Date.now() - 86400000,
      updatedAt: 10,
    },
    {
      id: 'n2',
      text: '便签墙可以像贴在工位隔板上：三种胶带颜色区分主题，但不要超过三种。',
      tags: ['设计'],
      createdAt: Date.now() - 86400000,
      updatedAt: 9,
    },
    { id: 'n3', text: '复盘里的柱状图只讲两件事：完成数与番茄数。', tags: ['复盘'], createdAt: Date.now() - 86400000, updatedAt: 8 },
    { id: 'n4', text: '空态不是失败，是给下一次留出的台面。', tags: ['方法'], createdAt: Date.now() - 86400000, updatedAt: 7 },
    {
      id: 'n5',
      text: '项目档案卡只展示下一步、阻塞点和进度，其他信息收进编辑抽屉。',
      tags: ['项目'],
      createdAt: Date.now() - 86400000,
      updatedAt: 6,
    },
    { id: 'n6', text: '每天收工前，复制一份复盘报告发给未来的自己。', tags: ['复盘'], createdAt: Date.now() - 86400000, updatedAt: 5 },
  ],
  projects: [
    { id: 'p1', name: '界面重构', stage: '收尾', next: '跑完整验收', blocker: '', status: 'active', updatedAt: 10 },
    {
      id: 'p2',
      name: '数据迁移',
      stage: '联调',
      next: '等接口字段',
      blocker: '接口字段还没冻结，联调排期往后推了两天。',
      status: 'blocked',
      updatedAt: 9,
    },
    { id: 'p3', name: '待办手账', stage: '已上线', next: '收集反馈', blocker: '', status: 'done', updatedAt: 8 },
    { id: 'p4', name: '月末归档', stage: '准备', next: '导出 JSON', blocker: '', status: 'active', updatedAt: 7 },
  ],
  diary: {
    ...(weekStart === today ? {} : { [weekStart]: '本周开头：先把工位台骨架立起来。' }),
    ...(weekMid !== today && weekMid !== weekStart ? { [weekMid]: '便签墙的胶带颜色定了三种。' } : {}),
    [today]: '今天把工作台主体和读数轨接起来了。',
  },
  diaryTs: { [today]: 10 },
  tomb: {},
  bin: [
    { id: 'b1', kind: 'note', rec: { id: 'b1', text: '过期便签', tags: [], createdAt: 1, updatedAt: 1 }, idx: 0, at: Date.now() - 3600000 },
    { id: 'b2', kind: 'task', rec: { ...tasks[4], id: 'b2', title: '已删除的旧任务' }, idx: 0, at: Date.now() - 7200000 },
  ],
  meta: {
    sample: false,
    itemsAtExport: 0,
    lastExport: null,
    lastOpen: today,
    created: 1,
    pomoLog: weekStart === today ? { [today]: 2 } : { [today]: 2, [weekStart]: 3 },
    lastChange: Date.now(),
  },
};

type Saved = ReturnType<typeof stateShape>;
function stateShape() {
  return structuredClone(state);
}

async function setup(page: Page, { theme = 'light', lang = 'zh', width = 1440, height = 900 } = {}) {
  await page.setViewportSize({ width, height });
  let snapshot = { revision: 1, data: stateShape() };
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
      localStorage.removeItem('pd_wb_uipref');
    },
    { theme },
  );
  await page.goto(lang === 'en' ? '/workbench.html?lang=en' : '/workbench.html');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await expect(page.getByTestId('workbench-view')).toBeVisible();
  await expect(page.getByTestId('workbench-view').getByRole('heading', { level: 2 })).toBeVisible();
  return () => snapshot.data as Saved;
}

async function goView(page: Page, key: '1' | '2' | '3' | '4' | '5' | '6', heading: string) {
  await page.keyboard.press(`Alt+${key}`);
  await expect(page.getByTestId('workbench-view').getByRole('heading', { level: 2, name: heading, exact: true })).toBeVisible();
}

async function expectNoHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="workbench-view"]');
    const rect = canvas?.getBoundingClientRect();
    return {
      doc: document.documentElement.scrollWidth <= window.innerWidth,
      canvasInView: !!rect && rect.right <= window.innerWidth + 0.5 && rect.left >= -0.5,
      canvasContent: !canvas || canvas.scrollWidth <= canvas.clientWidth + 1,
    };
  });
  expect(metrics).toEqual({ doc: true, canvasInView: true, canvasContent: true });
}

async function checkAccessibility(page: Page) {
  await expectNoHorizontalOverflow(page);
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect && Number(animation.effect.getTiming().iterations) !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
  if (await page.evaluate(() => !(window as unknown as { axe?: unknown }).axe)) await page.addScriptTag({ content: axeSource });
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
}

function shotPath(testInfo: { outputPath: (name: string) => string }, name: string) {
  const outDir = process.env.WB_SHOT_DIR;
  if (!outDir) return testInfo.outputPath(name);
  mkdirSync(outDir, { recursive: true });
  return path.join(outDir, name);
}

test('工位台·今日聚焦：读数轨、提醒与每日一记均取自真实数据', async ({ page }, testInfo) => {
  const saved = await setup(page);
  const view = page.getByTestId('workbench-view');
  const gauges = page.getByLabel('今日读数');
  await expect(gauges.locator('.wb-readout')).toHaveCount(4);
  await expect(gauges.locator('.wb-readout').nth(0)).toContainText('今日待办');
  await expect(gauges.locator('.wb-readout').nth(0)).toContainText('5');
  await expect(gauges.locator('.wb-readout').nth(1)).toContainText('1');
  await expect(gauges.locator('.wb-readout').nth(2)).toContainText('1');
  await expect(gauges.locator('.wb-readout').nth(3)).toContainText('2');
  await expect(view.getByText('还剩 5 件 · 预计 13 个番茄')).toBeVisible();
  await expect(page.locator('.wb-nudge')).toContainText('给今天留一点余地');
  await page.getByRole('button', { name: '隐藏提醒' }).click();
  await expect(page.locator('.wb-nudge')).toHaveCount(0);
  await expect(page.locator('.wb-overdue-panel')).toContainText('整理本周复盘数据');
  await expect(page.locator('.wb-today-panel')).toContainText('核对工作台五项读数');
  await expect(page.locator('.wb-blocked-panel')).toContainText('数据迁移');
  await expect(page.locator('.wb-blocked-panel')).toContainText('接口字段还没冻结');
  await expect(page.locator('.wb-blocked-panel')).toContainText('下一步：等接口字段');
  await page.getByRole('textbox', { name: '每日一记' }).fill('今天把工作台主体和读数轨接起来了。晚风正好。');
  await expect.poll(() => saved().diary[today]).toContain('晚风正好');
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'focus-1440-light.png') });
});

test('工位台·任务：筛选计数、快捷添加、五视图、批选与三段编辑抽屉', async ({ page }, testInfo) => {
  const saved = await setup(page);
  await goView(page, '2', '任务');
  await expect(page.locator('.wb-filter-count')).toHaveText(['6', '1', '4', '8', '1']);
  await expect(page.getByTestId('workbench-task')).toHaveCount(6);
  await page.getByRole('tab', { name: '逾期', exact: true }).click();
  await expect(page.getByTestId('workbench-task')).toHaveCount(1);
  await expect(page.getByTestId('workbench-task')).toContainText('整理本周复盘数据');
  await page.getByRole('tab', { name: '今天', exact: true }).click();
  await page.getByLabel('搜索任务').fill('本周');
  await expect(page.getByTestId('workbench-task')).toHaveCount(1);
  await expect(page.locator('.wb-filter-note')).toContainText('已筛选 · 1');
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.getByTestId('workbench-task')).toHaveCount(6);
  await page.getByRole('combobox', { name: '排序' }).click();
  await page.getByRole('option', { name: '按优先级', exact: true }).click();
  await expect(page.getByTestId('workbench-task').first()).toContainText('核对工作台五项读数');
  await page.getByLabel('快速添加任务').fill('验收工作台 明天 !1 #界面重构 ~2');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByTestId('workbench-task').filter({ hasText: '验收工作台' })).toBeVisible();
  await expect.poll(() => saved().tasks.some((task) => task.title === '验收工作台')).toBe(true);
  await page.getByRole('tab', { name: '看板', exact: true }).click();
  await page.getByRole('combobox', { name: '看板分组' }).click();
  await page.getByRole('option', { name: '按项目', exact: true }).click();
  await expect(page.locator('.wb-drop-grid')).toBeVisible();
  await expect(page.locator('.wb-drop-column')).toContainText(['未关联', '界面重构', '数据迁移', '待办手账', '月末归档']);
  await page.getByRole('tab', { name: '四象限', exact: true }).click();
  await expect(page.locator('.wb-drop-grid.is-matrix')).toBeVisible();
  await expect(page.locator('.wb-drop-column').first()).toContainText('P1 紧急且重要');
  await page.getByRole('tab', { name: '时间轴', exact: true }).click();
  await expect(page.locator('.wb-timeline')).toBeVisible();
  await expect(page.locator('.wb-timeline-day').filter({ hasText: '核对工作台五项读数' })).toContainText('核对工作台五项读数');
  await page.getByRole('tab', { name: '月历', exact: true }).click();
  await expect(page.locator('.wb-calendar')).toBeVisible();
  await expect(page.locator('.wb-day-panel')).toContainText(today);
  await page.getByRole('tab', { name: '列表', exact: true }).click();
  await page.getByRole('button', { name: '批量选择' }).click();
  await page.getByRole('checkbox', { name: '全选当前列表' }).click();
  await expect(page.locator('.wb-batch-dock')).toContainText('已选择 9');
  await page.getByRole('button', { name: '退出批选' }).click();
  await expect(page.locator('.wb-batch-dock')).toHaveCount(0);
  await page.getByRole('button', { name: '核对工作台五项读数', exact: true }).first().click();
  const editor = page.getByTestId('workbench-editor');
  await expect(editor).toBeVisible();
  await expect(editor).toContainText('编辑 任务');
  await expect(editor).toContainText('基本');
  await expect(editor).toContainText('排期与归属');
  await expect(editor).toContainText('补充');
  await expect(editor.getByLabel('标题')).toHaveValue('核对工作台五项读数');
  await editor.getByLabel('标题').fill('核对工作台五项读数（修订）');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('button', { name: '核对工作台五项读数（修订）', exact: true }).first()).toBeVisible();
  await expect.poll(() => saved().tasks.find((task) => task.id === 't1')?.title).toBe('核对工作台五项读数（修订）');
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'tasks-list-1440-light.png') });
});

test('工位台·灵感：便签墙搜索、标签筛选、新建、转任务与删除', async ({ page }, testInfo) => {
  const saved = await setup(page);
  await goView(page, '3', '灵感');
  await expect(page.locator('.wb-notes-index')).toContainText('6/6');
  await expect(page.locator('.wb-note-card')).toHaveCount(6);
  await expect(page.locator('.wb-note-card').first()).toHaveAttribute('data-tone', /\d/);
  await page.getByLabel('搜索灵感').fill('胶带');
  await expect(page.locator('.wb-note-card')).toHaveCount(1);
  await expect(page.locator('.wb-notes-index')).toContainText('1/6');
  await page.getByLabel('搜索灵感').fill('');
  await page.getByRole('combobox', { name: '灵感标签' }).click();
  await page.getByRole('option', { name: '设计', exact: true }).click();
  await expect(page.locator('.wb-note-card')).toHaveCount(2);
  await expect(page.locator('.wb-notes-index')).toContainText('2/6');
  await page.getByRole('combobox', { name: '灵感标签' }).click();
  await page.getByRole('option', { name: '全部标签', exact: true }).click();
  await page.getByRole('button', { name: '记录灵感' }).click();
  const editor = page.getByTestId('workbench-editor');
  await expect(editor).toContainText('新建 灵感');
  await editor.getByLabel('内容').fill('工位台便签：把提醒藏在细节点里，不要抢走读数。');
  await editor.getByLabel('标签').fill('设计, 新想法');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.wb-note-card').filter({ hasText: '工位台便签' })).toBeVisible();
  await expect.poll(() => saved().notes.length).toBe(7);
  const convertCard = page.locator('.wb-note-card').filter({ hasText: '空态不是失败' });
  await convertCard.getByRole('button', { name: '转为任务' }).click();
  await expect.poll(() => saved().tasks.some((task) => task.title.includes('空态不是失败'))).toBe(true);
  const newCard = page.locator('.wb-note-card').filter({ hasText: '工位台便签' });
  await newCard.getByRole('button', { name: '删除灵感' }).click();
  await expect.poll(() => saved().notes.length).toBe(6);
  await expect(page.locator('.wb-note-card').filter({ hasText: '工位台便签' })).toHaveCount(0);
  await expect(page.locator('.wb-note-card').first().getByRole('button').first()).toBeVisible();
  await page.locator('.wb-note-card').filter({ hasText: '复盘里的柱状图' }).locator('.wb-note-text').click();
  await expect(page.getByTestId('workbench-editor')).toContainText('编辑 灵感');
  await expect(page.getByTestId('workbench-editor').getByLabel('内容')).toHaveValue(/复盘里的柱状图/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('workbench-editor')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'notes-1440-light.png') });
});

test('工位台·项目：档案索引、阻塞点、关联任务折叠与项目抽屉', async ({ page }, testInfo) => {
  const saved = await setup(page);
  await goView(page, '4', '项目');
  await expect(page.locator('.wb-project-card')).toHaveCount(4);
  await expect(page.locator('.wb-projects-tally')).toContainText('进行中2');
  await expect(page.locator('.wb-projects-tally')).toContainText('受阻1');
  await expect(page.locator('.wb-projects-tally')).toContainText('已完成1');
  const blocked = page.locator('.wb-project-card[data-status="blocked"]');
  await expect(blocked).toContainText('接口字段还没冻结，联调排期往后推了两天。');
  await expect(blocked).toContainText('下一步：等接口字段');
  const pending = page.locator('.wb-project-card').filter({ hasText: '待办手账' });
  await expect(pending).toContainText('1/1');
  const active = page.locator('.wb-project-card').filter({ hasText: '界面重构' });
  await active.getByRole('button', { name: /关联任务 · 3/ }).click();
  await expect(active).toContainText('核对工作台五项读数');
  await expect(active).toContainText('整理本周复盘数据');
  await active.getByRole('button', { name: /关联任务 · 3/ }).click();
  await page.getByRole('combobox', { name: '项目状态筛选' }).click();
  await page.getByRole('option', { name: '受阻', exact: true }).click();
  await expect(page.locator('.wb-project-card')).toHaveCount(1);
  await page.getByRole('combobox', { name: '项目状态筛选' }).click();
  await page.getByRole('option', { name: '全部状态', exact: true }).click();
  await expect(page.locator('.wb-project-card')).toHaveCount(4);
  await active.getByRole('button', { name: '界面重构', exact: true }).click();
  const editor = page.getByTestId('workbench-editor');
  await expect(editor).toContainText('编辑 项目');
  await expect(editor.getByLabel('项目名称')).toHaveValue('界面重构');
  await editor.getByLabel('下一步').fill('跑完整验收并归档');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.wb-project-card').filter({ hasText: '界面重构' })).toContainText('下一步：跑完整验收并归档');
  await page.getByRole('button', { name: '新建项目' }).click();
  await expect(page.getByTestId('workbench-editor')).toContainText('新建 项目');
  await page.getByTestId('workbench-editor').getByLabel('项目名称').fill('十二月复盘');
  await page.getByTestId('workbench-editor').getByRole('button', { name: '保存' }).click();
  await expect(page.locator('.wb-project-card').filter({ hasText: '十二月复盘' })).toBeVisible();
  await expect.poll(() => saved().projects.some((project) => project.name === '十二月复盘')).toBe(true);
  await page.getByRole('button', { name: '删除项目 十二月复盘' }).click();
  await expect.poll(() => saved().projects.some((project) => project.name === '十二月复盘')).toBe(false);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'projects-1440-light.png') });
});

test('工位台·复盘：周期切换、真实报表、复制与下载', async ({ page }, testInfo) => {
  const saved = await setup(page);
  await goView(page, '5', '复盘');
  const gauges = page.getByLabel('复盘读数');
  await expect(gauges.locator('.wb-readout')).toHaveCount(4);
  await expect(gauges.locator('.wb-readout').nth(2)).toContainText('1');
  await expect(page.locator('.wb-review-chart')).toBeVisible();
  await expect(page.locator('.wb-history-panel')).toBeVisible();
  await expect(page.getByRole('table')).toContainText('界面重构');
  await expect(page.locator('.wb-diary-review')).toContainText('今天把工作台主体和读数轨接起来了。');
  await page.getByRole('radio', { name: '月复盘' }).click();
  await expect(page.locator('.wb-period-range')).toContainText('-01 –');
  await page.getByRole('radio', { name: '周复盘' }).click();
  await page.getByRole('button', { name: '上一周期' }).click();
  await expect(page.locator('.wb-lines-empty')).toContainText('本周期暂无每日一记');
  await page.getByRole('button', { name: '本期' }).click();
  await expect(page.locator('.wb-diary-review')).toContainText('今天把工作台主体和读数轨接起来了。');
  await page.getByRole('button', { name: '复制报告' }).click();
  await expect(page.locator('[data-sonner-toast]')).toContainText('报告已复制');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下载报告' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^workbench-review-\d{4}-\d{2}-\d{2}\.md$/);
  await expect.poll(() => saved().meta.pomoLog[today]).toBe(2);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'review-1440-light.png') });
});

test('工位台·数据与备份：导出、文件导入、健康检查、回收站与清空确认', async ({ page }, testInfo) => {
  const saved = await setup(page);
  await goView(page, '6', '数据与备份');
  await expect(page.locator('.wb-export-panel')).toContainText('18 条记录');
  await expect(page.locator('.wb-export-panel')).toContainText('数据保存于应用存储，可导出 JSON 备份。');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  await expect.poll(() => saved().meta.lastExport).toBeTruthy();
  await page.locator('#workbench-import').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...stateShape(),
        tasks: [...stateShape().tasks, { ...tasks[0], id: 'import-1', title: '来自备份的任务', updatedAt: Date.now() }],
      }),
    ),
  });
  await expect(page.locator('[data-sonner-toast]')).toContainText('导入完成');
  await expect.poll(() => saved().tasks.some((task) => task.title === '来自备份的任务')).toBe(true);
  await page.getByRole('button', { name: '健康检查' }).click();
  await expect(page.locator('.wb-health-note')).toContainText('记录完整，未发现重复 ID 或失效的项目关联。');
  await page.getByRole('button', { name: '重新载入' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('重新载入应用数据？');
  await page.getByRole('button', { name: '取消' }).click();
  const binRow = page.locator('.wb-bin-row').filter({ hasText: '过期便签' });
  await binRow.getByRole('button', { name: '恢复' }).click();
  await expect.poll(() => saved().notes.some((note) => note.text === '过期便签')).toBe(true);
  await page.getByRole('button', { name: '清空回收站' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('清空回收站？');
  await page.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '清空全部数据' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('清空全部数据？');
  await page.getByRole('button', { name: '取消' }).click();
  expect(saved().tasks.length).toBeGreaterThan(0);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shotPath(testInfo, 'backups-1440-light.png') });
});

test('工位台·弹窗与快捷键：搜索、番茄钟、快捷键、主题切换', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: /番茄钟/ }).click();
  const pomo = page.getByRole('dialog');
  await expect(pomo).toContainText('番茄钟');
  await expect(pomo).toContainText('一次专注一件事');
  const timer = pomo.getByRole('timer');
  await expect(timer).toHaveText('25:00');
  await pomo.getByRole('button', { name: '开始专注' }).click();
  await expect(pomo.getByRole('button', { name: '停止' })).toBeVisible();
  await pomo.getByRole('button', { name: '停止' }).click();
  await expect(pomo.getByRole('button', { name: '开始专注' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(page.getByPlaceholder('搜索任务、项目或灵感…')).toBeVisible();
  await page.getByPlaceholder('搜索任务、项目或灵感…').fill('复盘');
  await expect(page.getByRole('option', { name: /整理本周复盘数据/ })).toBeVisible();
  await page.getByRole('option', { name: /整理本周复盘数据/ }).click();
  await expect(page.getByTestId('workbench-editor')).toContainText('编辑 任务');
  await expect(page.getByTestId('workbench-editor').getByLabel('标题')).toHaveValue('整理本周复盘数据');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('workbench-editor')).toHaveCount(0);
  await page.getByRole('button', { name: '快捷键', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('更快地切换与记录');
  await expect(page.getByRole('dialog')).toContainText('Alt 1–6');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('n');
  await expect(page.getByTestId('workbench-editor')).toContainText('新建 任务');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('workbench-editor')).toHaveCount(0);
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

for (const theme of ['light', 'dark'] as const) {
  test(`工位台·${theme === 'light' ? '浅色' : '深色'} 1440 全视图视觉与可访问性`, async ({ page }, testInfo) => {
    await setup(page, { theme });
    const views: ['1' | '2' | '3' | '4' | '5' | '6', string, string][] = [
      ['1', '今日聚焦', 'focus'],
      ['2', '任务', 'tasks'],
      ['3', '灵感', 'notes'],
      ['4', '项目', 'projects'],
      ['5', '复盘', 'review'],
      ['6', '数据与备份', 'backups'],
    ];
    for (const [key, heading, name] of views) {
      await goView(page, key, heading);
      await checkAccessibility(page);
      await page.screenshot({ path: shotPath(testInfo, `${name}-1440-${theme}.png`) });
    }
    await goView(page, '2', '任务');
    await page.getByRole('tab', { name: '四象限', exact: true }).click();
    await expect(page.locator('.wb-drop-grid.is-matrix')).toBeVisible();
    await checkAccessibility(page);
    await page.screenshot({ path: shotPath(testInfo, `tasks-matrix-1440-${theme}.png`) });
    await page.getByRole('tab', { name: '月历', exact: true }).click();
    await expect(page.locator('.wb-calendar')).toBeVisible();
    await checkAccessibility(page);
    await page.screenshot({ path: shotPath(testInfo, `tasks-month-1440-${theme}.png`) });
    await page.getByRole('tab', { name: '列表', exact: true }).click();
    await page.getByRole('button', { name: '核对工作台五项读数', exact: true }).first().click();
    await expect(page.getByTestId('workbench-editor')).toContainText('补充');
    await checkAccessibility(page);
    await page.screenshot({ path: shotPath(testInfo, `task-editor-1440-${theme}.png`) });
    await page.keyboard.press('Escape');
  });
}

test('工位台·768 响应式：六视图无横向溢出且可访问', async ({ page }, testInfo) => {
  await setup(page, { width: 768, height: 900 });
  const views: ['1' | '2' | '3' | '4' | '5' | '6', string, string][] = [
    ['1', '今日聚焦', 'focus'],
    ['2', '任务', 'tasks'],
    ['3', '灵感', 'notes'],
    ['4', '项目', 'projects'],
    ['5', '复盘', 'review'],
    ['6', '数据与备份', 'backups'],
  ];
  for (const [key, heading, name] of views) {
    await goView(page, key, heading);
    await checkAccessibility(page);
    await page.screenshot({ path: shotPath(testInfo, `${name}-768.png`) });
  }
});

test('工位台·390 响应式：六视图无横向溢出且可访问', async ({ page }, testInfo) => {
  await setup(page, { width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '切换导航' })).toBeVisible();
  const views: ['1' | '2' | '3' | '4' | '5' | '6', string, string][] = [
    ['1', '今日聚焦', 'focus'],
    ['2', '任务', 'tasks'],
    ['3', '灵感', 'notes'],
    ['4', '项目', 'projects'],
    ['5', '复盘', 'review'],
    ['6', '数据与备份', 'backups'],
  ];
  for (const [key, heading, name] of views) {
    await goView(page, key, heading);
    await checkAccessibility(page);
    await page.screenshot({ path: shotPath(testInfo, `${name}-390.png`) });
  }
  await goView(page, '2', '任务');
  await page.getByRole('tab', { name: '看板', exact: true }).click();
  await expect(page.locator('.wb-drop-grid')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: shotPath(testInfo, 'tasks-board-390.png') });
});

test('工位台动效：筛选横线共享、新任务入场与完成后一次描线', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setup(page);
  await goView(page, '2', '任务');
  await expect(page.locator('[data-motion="wb-filter-underline"]')).toHaveCount(1);
  await page.getByRole('tab', { name: '全部', exact: true }).click();
  await expect(page.locator('[data-motion="wb-filter-underline"]')).toHaveCount(1);
  await page.getByLabel('快速添加任务').fill('动效验收任务');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  const added = page.getByTestId('workbench-task').filter({ hasText: '动效验收任务' });
  await expect(added).toHaveAttribute('data-motion', 'task-row');
  const target = page.locator('[data-testid="workbench-task"][data-task-id="t1"]');
  await expect(target).toHaveAttribute('data-just-done', 'false');
  await target.getByRole('checkbox', { name: /完成 核对工作台五项读数/ }).click();
  await expect(target).toHaveAttribute('data-just-done', 'true');
  await page.screenshot({ path: testInfo.outputPath('motion-workbench-done-1440.png') });
  const draw = await target
    .locator('.wb-task-check [data-slot="checkbox-indicator"] svg path')
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(draw).toBe('wb-check-draw');
  await expect(target).toHaveAttribute('data-just-done', 'false', { timeout: 2000 });
});
