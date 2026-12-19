import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

interface MockRun {
  id: string;
  sessionId: string;
  status: string;
  updatedAt: number;
  answer?: string;
  error?: string;
}
interface MockAttempt {
  runId: string;
  itemRevision: number;
  run: MockRun;
}
interface MockItem {
  id: string;
  title: string;
  note: string;
  due: string;
  dueTime: string;
  timeZone: string;
  prio: number;
  pid: string;
  repeat: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  lifecycle: string;
  materials: { id: string; version: number }[];
  attempts: MockAttempt[];
  sourceSessionId?: string;
  executionSessionId?: string;
}
interface MockProject {
  id: string;
  name: string;
}
interface MutationRecord {
  path: string;
  method: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
interface TodoState {
  items: MockItem[];
  projects: MockProject[];
  fail: boolean;
  delay: number;
  mutations: MutationRecord[];
}

function makeItem(over: Partial<MockItem> = {}): MockItem {
  return {
    id: 'item-default',
    title: '默认事项',
    note: '',
    due: '',
    dueTime: '',
    timeZone: 'Asia/Shanghai',
    prio: 3,
    pid: '',
    repeat: '',
    status: 'todo',
    createdAt: 1000,
    updatedAt: 1000,
    revision: 1,
    lifecycle: 'todo',
    materials: [],
    attempts: [],
    ...over,
  };
}

function shanghaiDate(offsetDays = 0) {
  const base = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${base}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function richFixture() {
  const today = shanghaiDate(0);
  const yesterday = shanghaiDate(-1);
  const future = shanghaiDate(10);
  const projects: MockProject[] = [
    { id: 'proj-thesis', name: '毕业论文' },
    { id: 'proj-lab', name: '实验室' },
  ];
  const items: MockItem[] = [
    makeItem({
      id: 'overdue-todo',
      title: '整理实验原始数据',
      note: '核对红外光谱原始数据，并整理异常峰位。',
      due: yesterday,
      dueTime: '10:30',
      prio: 1,
      pid: 'proj-thesis',
      repeat: 'weekly',
      materials: [
        { id: 'mat-1', version: 2 },
        { id: 'mat-2', version: 1 },
      ],
      attempts: [
        {
          runId: 'run-failed',
          itemRevision: 1,
          run: { id: 'run-failed', sessionId: 'sess-old', status: 'failed', updatedAt: 50, error: '上次解析中断' },
        },
      ],
    }),
    makeItem({
      id: 'today-review',
      title: '确认文献综述改写结果',
      note: '模型已经给出修改稿，确认后归档。\n重点核对引用编号。',
      due: today,
      dueTime: '16:00',
      prio: 2,
      pid: 'proj-thesis',
      lifecycle: 'review',
      revision: 2,
      sourceSessionId: 'sess-source',
      executionSessionId: 'sess-exec',
      materials: [{ id: 'mat-3', version: 1 }],
      attempts: [
        {
          runId: 'run-review',
          itemRevision: 1,
          run: {
            id: 'run-review',
            sessionId: 'sess-exec',
            status: 'completed',
            updatedAt: 200,
            answer: '已完成文献综述改写，共调整 6 处引用。',
          },
        },
        {
          runId: 'run-interrupted',
          itemRevision: 0,
          run: { id: 'run-interrupted', sessionId: 'sess-exec', status: 'interrupted', updatedAt: 150, error: '运行被中断' },
        },
      ],
    }),
    makeItem({
      id: 'running-todo',
      title: '生成组会汇报大纲',
      note: '按实验进度生成 8 页提纲。',
      due: today,
      dueTime: '14:00',
      prio: 3,
      pid: 'proj-lab',
      executionSessionId: 'sess-active',
      attempts: [
        {
          runId: 'run-active',
          itemRevision: 1,
          run: { id: 'run-active', sessionId: 'sess-active', status: 'running', updatedAt: 300 },
        },
      ],
    }),
    makeItem({
      id: 'future-todo',
      title: '预约流变仪测试',
      due: future,
      prio: 4,
      pid: 'proj-lab',
      repeat: 'monthly',
    }),
    makeItem({
      id: 'undated-todo',
      title: '整理读完的文献笔记',
      note: '先列出需要回看的五篇综述。',
      prio: 3,
    }),
    makeItem({
      id: 'done-item',
      title: '回复合作者邮件',
      due: yesterday,
      prio: 2,
      lifecycle: 'done',
      status: 'done',
      attempts: [
        {
          runId: 'run-done',
          itemRevision: 1,
          run: { id: 'run-done', sessionId: 'sess-done', status: 'completed', updatedAt: 100, answer: '已回复邮件。' },
        },
      ],
    }),
    makeItem({
      id: 'archived-item',
      title: '归档旧版实验方案',
      prio: 4,
      lifecycle: 'archived',
      status: 'archived',
    }),
  ];
  return { today, yesterday, future, projects, items };
}

async function setupTodo(page: Page, options: { items?: MockItem[]; projects?: MockProject[]; delay?: number } = {}) {
  const fixture = richFixture();
  const state: TodoState = {
    items: options.items ? structuredClone(options.items) : fixture.items,
    projects: options.projects ?? fixture.projects,
    fail: false,
    delay: options.delay ?? 0,
    mutations: [],
  };
  let seq = 0;

  await page.route(/\/api\/items(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname;
    if (state.delay > 0) await new Promise((resolve) => setTimeout(resolve, state.delay));
    if (method === 'GET' && path === '/api/items') {
      if (state.fail) {
        await route.fulfill({ status: 500, json: { error: '服务端读取失败' } });
        return;
      }
      await route.fulfill({ json: { items: state.items, projects: state.projects } });
      return;
    }
    const raw = request.postData();
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const record: MutationRecord = {
      path,
      method,
      body,
      headers: { 'idempotency-key': request.headers()['idempotency-key'] ?? '' },
    };
    state.mutations.push(record);
    const segments = path.split('/').filter(Boolean);
    const id = decodeURIComponent(segments[2] ?? '');
    if (method === 'POST' && path === '/api/items') {
      seq += 1;
      const created = makeItem({
        id: `new-${seq}`,
        title: String(body.title ?? ''),
        timeZone: String(body.timeZone ?? 'Asia/Shanghai'),
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      state.items.unshift(created);
      await route.fulfill({ json: { item: created } });
      return;
    }
    if (method === 'POST' && segments[3] === 'execute') {
      await route.fulfill({ json: { sessionId: 'test-session-1' } });
      return;
    }
    if (method === 'PATCH' && segments[1] === 'items' && id) {
      const target = state.items.find((entry) => entry.id === id);
      if (!target) {
        await route.fulfill({ status: 404, json: { error: '事项不存在' } });
        return;
      }
      const { revision, ...patch } = body;
      Object.assign(target, patch);
      target.revision = Number(revision ?? target.revision) + 1;
      if (typeof patch.lifecycle === 'string') target.status = patch.lifecycle;
      target.updatedAt += 1;
      await route.fulfill({ json: { item: target } });
      return;
    }
    await route.fulfill({ status: 200, json: { ok: true } });
  });

  await page.route(/\/api\/materials\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/materials/register') {
      await route.fulfill({ json: { id: 'mat-new', name: '工作区资料.txt', version: 1 } });
      return;
    }
    const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const names: Record<string, string> = {
      'mat-1': '实验数据汇总.xlsx',
      'mat-2': '峰位标注.png',
      'mat-3': '文献综述改写稿.md',
    };
    const versions: Record<string, number> = { 'mat-1': 2, 'mat-2': 1, 'mat-3': 1 };
    await route.fulfill({
      json: {
        id,
        name: names[id] ?? '关联资料',
        version: versions[id] ?? 1,
        kind: 'file',
        mimeType: 'text/plain',
        size: 1024,
        createdAt: Date.now(),
        content: '示例内容',
      },
    });
  });

  await page.route(/\/api\/v2\/runs/, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.pathname === '/api/v2/runs') {
      const sessionId = url.searchParams.get('sessionId');
      const runs = sessionId === 'sess-exec' ? [{ id: 'run-review', sessionId: 'sess-exec', status: 'completed', updatedAt: 200 }] : [];
      await route.fulfill({ json: runs });
      return;
    }
    if (route.request().method() === 'GET' && url.pathname === '/api/v2/runs/run-review/artifacts') {
      await route.fulfill({
        json: [
          {
            id: 'art-1',
            runId: 'run-review',
            callId: 'call-1',
            kind: 'file',
            label: '文献综述改写稿.md',
            ref: 'materials/mat-3',
            createdAt: 1700000000000,
            metadata: { status: 'final', format: 'markdown', count: 3 },
          },
        ],
      });
      return;
    }
    await route.fulfill({ json: {} });
  });

  await page.route(/\/\?session=/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>会话占位</p></body></html>',
    }),
  );

  return { state, fixture };
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
}

async function checkNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    hub: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.todo-hub.todo-canvas')).map((element) => element.scrollWidth - element.clientWidth),
    ),
    sheets: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.todo-sheet')).map((element) => element.scrollWidth - element.clientWidth),
    ),
    dialogs: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.todo-dialog')).map((element) => element.scrollWidth - element.clientWidth),
    ),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.hub).toBeLessThanOrEqual(1);
  expect(overflow.sheets).toBeLessThanOrEqual(1);
  expect(overflow.dialogs).toBeLessThanOrEqual(1);
}

async function checkAccessibility(page: Page) {
  await expect
    .poll(() =>
      page
        .locator('[data-sonner-toast][data-removed="false"]')
        .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).opacity === '1')),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const animations = document.getAnimations().filter((animation) => {
      if (animation.playState !== 'running') return false;
      const timing = animation.effect?.getComputedTiming();
      return typeof timing?.iterations === 'number' && Number.isFinite(timing.iterations);
    });
    await Promise.race([
      Promise.allSettled(animations.map((animation) => animation.finished)),
      new Promise((resolve) => setTimeout(resolve, 700)),
    ]);
  });
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: {
          run(): Promise<{
            violations: { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[];
          }>;
        };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'serious' || item.impact === 'critical')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
  await checkNoOverflow(page);
}

function card(page: Page, title: string) {
  return page.getByTestId('personal-item').filter({ hasText: title });
}

function tab(page: Page, label: string) {
  return page.locator('.todo-tab').filter({ hasText: label });
}

async function expectTitles(page: Page, titles: string[]) {
  await expect(page.locator('.todo-entry .todo-entry-title')).toHaveText(titles);
}

test('待办手账 1440：明暗富数据、真实读数、事项行与事项折页', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  const { fixture } = await setupTodo(page);
  await page.goto('/todo.html');

  await expect(page.getByRole('heading', { level: 1, name: '待办' })).toBeVisible();
  await expect(page.locator('.todo-eyebrow')).toHaveText('待办手账');
  const stats = page.locator('.todo-stats .todo-stat');
  await expect(stats.locator('dt')).toHaveText(['未完成', '今日', '待确认']);
  await expect(stats.locator('dd')).toHaveText(['5', '3', '1']);
  const tabs = page.locator('.todo-tabs [data-slot="toggle-group-item"]');
  await expect(tabs.locator('.todo-tab-label')).toHaveText(['未完成', '今日', '接下来', '全部', '已完成', '已归档']);
  await expect(tabs.locator('.todo-tab-count')).toHaveText(['5', '3', '1', '7', '1', '1']);
  await expect(tab(page, '未完成')).toHaveAttribute('data-state', 'on');
  await expectTitles(page, ['整理实验原始数据', '确认文献综述改写结果', '生成组会汇报大纲', '预约流变仪测试', '整理读完的文献笔记']);

  const overdue = card(page, '整理实验原始数据');
  await expect(overdue).toHaveAttribute('data-lifecycle', 'todo');
  await expect(overdue).toHaveAttribute('data-priority', '1');
  await expect(overdue).toHaveAttribute('data-due-tone', 'overdue');
  await expect(overdue.locator('.todo-due-date')).toHaveText(fixture.yesterday);
  await expect(overdue.locator('.todo-due-time')).toContainText('10:30');
  await expect(overdue.locator('.todo-due-time')).toContainText('Asia/Shanghai');
  await expect(overdue.locator('.todo-due-flag')).toHaveText('逾期');
  await expect(overdue.locator('.todo-tag--prio')).toHaveText('优先级 紧急');
  await expect(overdue.locator('.todo-last-run')).toHaveText('最近执行：失败');
  const overdueMeta = overdue.locator('.todo-entry-meta');
  await expect(overdueMeta).toContainText('项目 · 毕业论文');
  await expect(overdueMeta).toContainText('重复 · 每周');
  await expect(overdueMeta).toContainText('资料 2');
  await expect(overdue.locator('.todo-entry-note')).toContainText('核对红外光谱原始数据');

  const review = card(page, '确认文献综述改写结果');
  await expect(review).toHaveAttribute('data-lifecycle', 'review');
  await expect(review).toHaveAttribute('data-due-tone', 'today');
  await expect(review.locator('.todo-tag--review')).toHaveText('结果待确认');
  await expect(review.locator('.todo-tag--prio')).toHaveText('优先级 高');
  await expect(review.locator('.todo-due-flag')).toHaveText('今天');
  await expect(review.getByRole('button', { name: '确认完成', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: '重新打开', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: '现在执行', exact: true })).toHaveCount(0);

  const running = card(page, '生成组会汇报大纲');
  await expect(running).toHaveAttribute('data-running', 'true');
  await expect(running.locator('.todo-run-tag')).toContainText('执行中');
  await expect(running.locator('.todo-run-dot')).toHaveCount(1);
  await expect(running.getByRole('button', { name: '查看执行', exact: true })).toBeVisible();
  await expect(running.getByRole('button', { name: '标记完成', exact: true })).toBeVisible();

  const future = card(page, '预约流变仪测试');
  await expect(future.locator('.todo-due-date')).toHaveText(fixture.future);
  await expect(future.locator('.todo-due-flag')).toHaveText('接下来');
  await expect(future.locator('.todo-tag--prio')).toHaveText('优先级 低');
  await expect(future.locator('.todo-entry-meta')).toContainText('重复 · 每月');

  const undated = card(page, '整理读完的文献笔记');
  await expect(undated.locator('.todo-due-date--empty')).toHaveText('未排期');
  await expect(undated).toHaveAttribute('data-due-tone', 'none');
  await expect(undated.locator('.todo-entry-meta')).toHaveCount(0);

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-1440-light.png'), fullPage: true });

  await review.getByRole('button', { name: '确认文献综述改写结果', exact: true }).click();
  const detail = page.getByRole('dialog');
  await expect(detail).toBeVisible();
  await expect(detail).toHaveClass(/todo-dialog--detail/);
  await expect(detail.getByText('事项折页', { exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: '确认文献综述改写结果' })).toBeVisible();
  await expect(detail.locator('.todo-detail-note')).toContainText('重点核对引用编号。');
  await expect(detail.getByRole('button', { name: '来源会话', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '执行会话', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '文献综述改写稿.md', exact: true })).toBeVisible();
  await expect(detail.locator('.todo-attempt')).toHaveCount(2);
  const firstAttempt = detail.locator('.todo-attempt').nth(0);
  await expect(firstAttempt).toContainText('执行版本 1');
  await expect(firstAttempt).toContainText('执行完成');
  await expect(firstAttempt).toContainText('事项已更新');
  await expect(firstAttempt).toContainText('已完成文献综述改写，共调整 6 处引用。');
  const secondAttempt = detail.locator('.todo-attempt').nth(1);
  await expect(secondAttempt).toContainText('执行版本 0');
  await expect(secondAttempt).toContainText('已中断');
  await expect(secondAttempt).toContainText('运行被中断');
  await expect(secondAttempt.getByRole('button', { name: '继续任务', exact: true })).toBeVisible();
  await expect(secondAttempt.getByRole('button', { name: '另起执行', exact: true })).toBeVisible();
  await expect(detail.getByRole('region', { name: '任务文件' })).toContainText('文献综述改写稿.md');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-detail-1440.png') });
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();

  await running.getByRole('button', { name: '生成组会汇报大纲', exact: true }).click();
  const runningDetail = page.getByRole('dialog');
  await expect(runningDetail.locator('.todo-attempt').first()).toContainText('执行中');
  await expect(runningDetail.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(runningDetail).toBeHidden();

  await page.evaluate(() => {
    localStorage.setItem('maharness-theme', 'dark');
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.classList.add('dark');
  });
  await expect(page.getByRole('heading', { level: 1, name: '待办' })).toBeVisible();
  await expect(card(page, '整理实验原始数据')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-1440-dark.png'), fullPage: true });
});

test('待办手账：筛选计数、快捷记入与刷新同步', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  const { state } = await setupTodo(page);
  await page.goto('/todo.html');
  await expectTitles(page, ['整理实验原始数据', '确认文献综述改写结果', '生成组会汇报大纲', '预约流变仪测试', '整理读完的文献笔记']);

  await tab(page, '今日').click();
  await expectTitles(page, ['整理实验原始数据', '确认文献综述改写结果', '生成组会汇报大纲']);
  await tab(page, '接下来').click();
  await expectTitles(page, ['预约流变仪测试']);
  await tab(page, '全部').click();
  await expect(page.locator('.todo-entry')).toHaveCount(7);
  await tab(page, '已完成').click();
  await expectTitles(page, ['回复合作者邮件']);
  await tab(page, '已归档').click();
  await expectTitles(page, ['归档旧版实验方案']);
  await tab(page, '未完成').click();
  await expect(page.locator('.todo-entry')).toHaveCount(5);

  const input = page.getByLabel('新增个人事项');
  const add = page.getByRole('button', { name: '添加', exact: true });
  await expect(add).toBeDisabled();
  await input.fill('新记一件事');
  await expect(add).toBeEnabled();
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(add).toBeDisabled();
  const create = state.mutations.find((entry) => entry.method === 'POST' && entry.path === '/api/items');
  expect(create).toBeTruthy();
  expect(create?.body.title).toBe('新记一件事');
  expect(typeof create?.body.operationId).toBe('string');
  expect(String(create?.body.operationId)).not.toBe('');
  expect(typeof create?.body.timeZone).toBe('string');
  await expect(card(page, '新记一件事')).toBeVisible();
  await expect(tab(page, '未完成').locator('.todo-tab-count')).toHaveText('6');

  state.items.push(
    makeItem({
      id: 'server-added',
      title: '服务端新增事项',
      due: shanghaiDate(2),
      attempts: [],
    }),
  );
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(card(page, '服务端新增事项')).toBeVisible();
  await expect(tab(page, '未完成').locator('.todo-tab-count')).toHaveText('7');
  await expect(tab(page, '接下来').locator('.todo-tab-count')).toHaveText('2');

  await card(page, '新记一件事').getByRole('button', { name: '新记一件事', exact: true }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByRole('heading', { name: '新记一件事' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
});

test('待办手账：改写事项、生命周期动作与现在执行契约', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  const { state } = await setupTodo(page);
  await page.goto('/todo.html');

  const target = card(page, '整理实验原始数据');
  await target.getByRole('button', { name: '编辑', exact: true }).click();
  const edit = page.getByRole('dialog');
  await expect(edit).toBeVisible();
  await expect(edit).toHaveClass(/todo-dialog--edit/);
  await expect(edit.getByText('改写事项', { exact: true })).toBeVisible();
  await expect(edit.getByRole('heading', { name: '编辑事项' })).toBeVisible();
  for (const sectionTitle of ['01 写什么', '02 排到哪天', '03 归到哪类', '04 附上资料']) {
    await expect(edit.getByText(sectionTitle, { exact: true })).toBeVisible();
  }
  await expect(edit.getByLabel('标题', { exact: true })).toHaveValue('整理实验原始数据');
  await expect(edit.getByLabel('说明', { exact: true })).toHaveValue('核对红外光谱原始数据，并整理异常峰位。');
  await expect(edit.getByLabel('日期', { exact: true })).toHaveValue(shanghaiDate(-1));
  await expect(edit.getByLabel('时间（可选）')).toHaveValue('10:30');
  await expect(edit.getByLabel('时区', { exact: true })).toHaveValue('Asia/Shanghai');
  await expect(edit.getByLabel('事项优先级')).toBeVisible();
  await expect(edit.getByLabel('事项项目')).toBeVisible();
  await expect(edit.getByLabel('事项重复')).toBeVisible();
  await expect(edit.getByLabel('关联资料（最多10个）')).toHaveAttribute('type', 'file');
  await expect(edit.getByLabel('工作区文件路径')).toHaveValue('');
  await expect(edit.getByRole('button', { name: '移除', exact: true })).toHaveCount(2);
  await expect(edit.getByText('实验数据汇总.xlsx', { exact: true })).toBeVisible();
  await expect(edit.getByText('峰位标注.png', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('todo-edit-1440.png') });

  await edit.getByLabel('标题', { exact: true }).fill('整理实验原始数据（修订）');
  await edit.getByLabel('说明', { exact: true }).fill('新的说明文字');
  const newDue = shanghaiDate(5);
  await edit.getByLabel('日期', { exact: true }).fill(newDue);
  await edit.getByLabel('时间（可选）').fill('09:15');
  await edit.getByLabel('事项优先级').click();
  await page.getByRole('option', { name: '高', exact: true }).click();
  await edit.getByLabel('事项项目').click();
  await page.getByRole('option', { name: '实验室', exact: true }).click();
  await edit.getByLabel('事项重复').click();
  await page.getByRole('option', { name: '每周', exact: true }).click();
  await edit.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.method === 'PATCH').length).toBe(1);
  const editPatch = state.mutations.find((entry) => entry.method === 'PATCH');
  expect(editPatch?.path).toBe('/api/items/overdue-todo');
  expect(editPatch?.body).toMatchObject({
    revision: 1,
    title: '整理实验原始数据（修订）',
    note: '新的说明文字',
    prio: 2,
    due: newDue,
    dueTime: '09:15',
    timeZone: 'Asia/Shanghai',
    repeat: 'weekly',
    pid: 'proj-lab',
    materials: [
      { id: 'mat-1', version: 2 },
      { id: 'mat-2', version: 1 },
    ],
  });
  await expect(edit).toBeHidden();
  const edited = card(page, '整理实验原始数据（修订）');
  await expect(edited).toBeVisible();
  await expect(edited.locator('.todo-tag--prio')).toHaveText('优先级 高');
  await expect(edited.locator('.todo-entry-meta')).toContainText('项目 · 实验室');

  await edited.getByRole('button', { name: '标记完成', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.method === 'PATCH').length).toBe(2);
  expect(state.mutations.filter((entry) => entry.method === 'PATCH')[1].body).toMatchObject({ lifecycle: 'done' });
  await expect(edited).toHaveCount(0);
  await tab(page, '已完成').click();
  const doneCard = card(page, '整理实验原始数据（修订）');
  await expect(doneCard).toBeVisible();
  await doneCard.getByRole('button', { name: '重新打开', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.method === 'PATCH').length).toBe(3);
  expect(state.mutations.filter((entry) => entry.method === 'PATCH')[2].body).toMatchObject({ lifecycle: 'todo' });
  await tab(page, '未完成').click();
  const reopened = card(page, '整理实验原始数据（修订）');
  await expect(reopened).toBeVisible();
  await reopened.getByRole('button', { name: '归档', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.method === 'PATCH').length).toBe(4);
  expect(state.mutations.filter((entry) => entry.method === 'PATCH')[3].body).toMatchObject({ lifecycle: 'archived' });
  await expect(reopened).toHaveCount(0);
  await tab(page, '已归档').click();
  await expect(card(page, '整理实验原始数据（修订）')).toBeVisible();
  await tab(page, '未完成').click();

  const review = card(page, '确认文献综述改写结果');
  await review.getByRole('button', { name: '确认完成', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.method === 'PATCH').length).toBe(5);
  expect(state.mutations.filter((entry) => entry.method === 'PATCH')[4].body).toMatchObject({ lifecycle: 'done', revision: 2 });
  await expect(review).toHaveCount(0);

  await card(page, '预约流变仪测试').getByRole('button', { name: '现在执行', exact: true }).click();
  await expect.poll(() => state.mutations.filter((entry) => entry.path.endsWith('/execute')).length).toBe(1);
  const execute = state.mutations.find((entry) => entry.path.endsWith('/execute'));
  expect(execute?.method).toBe('POST');
  expect(execute?.path).toBe('/api/items/future-todo/execute');
  expect(execute?.body).toMatchObject({ revision: 1, newAttempt: false });
  expect(execute?.headers['idempotency-key']).toBeTruthy();
  await expect(page).toHaveURL(/\/\?session=test-session-1$/);
  await expect(page.getByText('会话占位')).toBeVisible();
});

test('待办手账速览：三分区、顺序、RunFiles 与空态', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  const { state } = await setupTodo(page);
  await page.goto('/todo.html?view=overview');

  await expect(page.getByRole('heading', { level: 1, name: '工作台' })).toBeVisible();
  await expect(page.locator('.todo-eyebrow')).toHaveText('待办手账 · 速览');
  const stats = page.locator('.todo-stats .todo-stat');
  await expect(stats.locator('dt')).toHaveText(['今日', '执行中', '最近结果']);
  await expect(stats.locator('dd')).toHaveText(['3', '1', '2']);
  await expect(page.locator('.todo-tabs')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '完整工作台', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '历史清单', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('新增个人事项')).toBeVisible();

  const sections = page.locator('.todo-overview .todo-section');
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(0)).toHaveAttribute('aria-label', '今日事项');
  await expect(sections.nth(0).getByRole('heading', { name: '今日及逾期事项' })).toBeVisible();
  await expect(sections.nth(0).locator('.todo-entry-title')).toHaveText(['整理实验原始数据', '确认文献综述改写结果', '生成组会汇报大纲']);
  await expect(sections.nth(1)).toHaveAttribute('aria-label', '正在执行');
  await expect(sections.nth(1).getByRole('heading', { name: '正在执行' })).toBeVisible();
  await expect(sections.nth(1).locator('.todo-entry-title')).toHaveText(['生成组会汇报大纲']);
  await expect(sections.nth(2)).toHaveAttribute('aria-label', '最近结果');
  await expect(sections.nth(2).getByRole('heading', { name: '最近结果与待确认事项' })).toBeVisible();
  await expect(sections.nth(2).locator('.todo-entry-title')).toHaveText(['确认文献综述改写结果', '回复合作者邮件']);
  await expect(sections.nth(2).getByRole('region', { name: '任务文件' })).toContainText('文献综述改写稿.md');

  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-overview-1440.png'), fullPage: true });

  state.items = [makeItem({ id: 'only-todo', title: '唯一待办', due: shanghaiDate(0) })];
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.todo-stats .todo-stat dd')).toHaveText(['1', '0', '0']);
  await expect(sections.nth(1).locator('.todo-section-empty')).toHaveText('暂无执行中的事项');
  await expect(sections.nth(2).locator('.todo-section-empty')).toHaveText('暂无最近结果');
  await expect(sections.nth(2).locator('.todo-entry')).toHaveCount(0);
});

test('待办手账加载、失败便条与空白手账', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  const { state } = await setupTodo(page, {
    items: [makeItem({ id: 'slow-item', title: '等待加载的事项', due: shanghaiDate(0) })],
    delay: 700,
  });
  await page.goto('/todo.html', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('todo-skeleton')).toBeVisible();
  await expect(page.getByText('暂无事项，先记一件想做的事吧')).toHaveCount(0);
  await expect(page.locator('.todo-stats .todo-stat dd')).toHaveText(['—', '—', '—']);
  await expect(page.getByLabel('新增个人事项')).toBeVisible();
  await page.getByLabel('新增个人事项').fill('加载中也不能提交');
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
  await expect(card(page, '等待加载的事项')).toBeVisible();
  await expect(page.getByTestId('todo-skeleton')).toHaveCount(0);
  await expect(page.locator('.todo-stats .todo-stat dd')).toHaveText(['1', '1', '0']);
  await page.getByLabel('新增个人事项').fill('');
  state.delay = 0;

  state.fail = true;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByText('读取失败', { exact: true })).toBeVisible();
  await expect(page.getByText(/服务端读取失败/)).toBeVisible();
  await expect(card(page, '等待加载的事项')).toBeVisible();
  state.fail = false;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByText('读取失败', { exact: true })).toHaveCount(0);
  await expect(card(page, '等待加载的事项')).toBeVisible();

  state.items = [];
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.todo-stats .todo-stat dd')).toHaveText(['0', '0', '0']);
  await expect(page.locator('.todo-tab-count')).toHaveText(['0', '0', '0', '0', '0', '0']);
  await expect(page.locator('.todo-empty')).toContainText('暂无事项，先记一件想做的事吧');
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-empty-1440.png'), fullPage: true });
});

test('待办手账 768 与 390：无横向溢出、弹窗宽度与可访问性', async ({ page }, testInfo) => {
  await setTheme(page, 'light');
  await setupTodo(page);

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/todo.html');
  await expect(card(page, '整理实验原始数据')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-768.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/todo.html');
  await expect(card(page, '整理实验原始数据')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-390.png'), fullPage: true });

  await card(page, '确认文献综述改写结果').getByRole('button', { name: '确认文献综述改写结果', exact: true }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByRole('heading', { name: '确认文献综述改写结果' })).toBeVisible();
  const detailBox = await detail.boundingBox();
  expect(detailBox?.width ?? 0).toBeLessThanOrEqual(366 + 1);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('todo-detail-390.png') });
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();

  await card(page, '整理实验原始数据').getByRole('button', { name: '编辑', exact: true }).click();
  const edit = page.getByRole('dialog');
  await expect(edit.getByRole('heading', { name: '编辑事项' })).toBeVisible();
  const editBox = await edit.boundingBox();
  expect(editBox?.width ?? 0).toBeLessThanOrEqual(366 + 1);
  await checkNoOverflow(page);
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();

  await page.goto('/todo.html?view=overview');
  await expect(page.getByRole('heading', { level: 1, name: '工作台' })).toBeVisible();
  await checkNoOverflow(page);
  await expect(page.getByRole('heading', { name: '最近结果与待确认事项' })).toBeVisible();
});

test('待办手账动效：完成时浮出对勾徽标并退出列表', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  await setupTodo(page);
  await page.goto('/todo.html');
  const target = card(page, '整理实验原始数据');
  await expect(target).toHaveAttribute('data-motion', 'todo-row');
  await target.getByRole('button', { name: '标记完成', exact: true }).click();
  await expect(target).toHaveAttribute('data-just-done', 'true');
  await expect(target.locator('[data-motion="todo-check"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('motion-todo-check-1440.png') });
  await expect(target).toHaveCount(0);
});

test('待办手账动效：减少动效偏好下完成不绘制对勾与洗底', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  await setupTodo(page);
  await page.goto('/todo.html');
  await tab(page, '全部').click();
  const target = card(page, '整理实验原始数据');
  await target.getByRole('button', { name: '标记完成', exact: true }).click();
  await expect(target).toHaveAttribute('data-just-done', 'true');
  await expect(target.locator('[data-motion="todo-check"]')).toHaveCount(0);
  expect(await target.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
});
