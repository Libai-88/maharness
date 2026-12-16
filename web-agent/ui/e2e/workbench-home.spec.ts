import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { WorkbenchItem, WorkbenchSummary } from '../src/workbench-api';
import { setupTaskPage } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const TODAY = '2026-12-16';

function item(id: string, title: string, patch: Partial<WorkbenchItem> = {}): WorkbenchItem {
  return { id, title, lifecycle: 'todo', revision: 1, ...patch };
}

function makeSummary(): WorkbenchSummary {
  const now = Date.now();
  return {
    schemaVersion: 1,
    today: TODAY,
    overdue: [item('i3', '补交上周实验周报', { due: '2026-12-14', note: '已拖 2 天' })],
    todayItems: [
      item('i1', '整理组会汇报提纲', { due: TODAY, dueTime: '14:00', note: '重点讲 R² 与特征工程' }),
      item('i2', '核对 MEK 实验记录', { due: TODAY }),
    ],
    upcoming: [
      item('i4', '准备周五组会演示', { due: '2026-12-18', dueTime: '09:30' }),
      item('i5', '整理 FTIR 分峰对比图', { due: '2026-12-20' }),
    ],
    unscheduled: [item('i6', '阅读自修复聚氨酯相关文献', { note: '先看 3 篇综述' })],
    pendingAutomations: [
      {
        id: 'a1',
        name: '每周项目进展汇总',
        prompt: '整理本周新增文件并生成进展摘要。',
        state: 'draft',
        approval: 'pending',
        nextDueAt: new Date(2026, 11, 18, 9).getTime(),
        revision: 1,
        trigger: {},
      },
      {
        id: 'a2',
        name: '每日实验日志提醒',
        prompt: '每天晚上汇总当天的实验记录与待办。',
        state: 'draft',
        approval: 'pending',
        revision: 1,
        trigger: {},
      },
    ],
    automations: [],
    recentRuns: [
      {
        id: 'r1',
        sessionId: 'task-session',
        objective: '分析 MEK 预测模型的特征重要性',
        status: 'completed',
        providerId: 'spark-live',
        model: 'spark-x2.6',
        cost: 0.02,
        tokensIn: 30000,
        tokensOut: 3000,
        createdAt: now - 3_600_000,
        updatedAt: now - 3_000_000,
        authorization: { workspace: 'fixture', profile: 'standard', readOnly: false, revision: 0 },
      },
      {
        id: 'r2',
        sessionId: 'task-session',
        objective: '把组会提纲整理成 8 页幻灯片',
        status: 'running',
        providerId: 'spark-live',
        model: 'spark-x2.6',
        cost: 0,
        tokensIn: 0,
        tokensOut: 0,
        createdAt: now - 600_000,
        updatedAt: now - 600_000,
        authorization: { workspace: 'fixture', profile: 'standard', readOnly: false, revision: 0 },
      },
      {
        id: 'r3',
        sessionId: 'task-session',
        objective: '检查 FTIR 数据清洗脚本',
        status: 'failed',
        providerId: 'spark-live',
        model: 'spark-x2.6',
        cost: 0,
        tokensIn: 0,
        tokensOut: 0,
        createdAt: now - 86_400_000,
        updatedAt: now - 86_000_000,
        authorization: { workspace: 'fixture', profile: 'standard', readOnly: false, revision: 0 },
      },
    ],
    artifacts: [
      {
        id: 'f1',
        runId: 'r1',
        label: 'outputs/MEK_特征分析.md',
        ref: 'outputs/MEK_特征分析.md',
        kind: 'file',
        createdAt: now - 3_000_000,
      },
      {
        id: 'f2',
        runId: 'r1',
        label: 'outputs/组会汇报提纲.md',
        ref: 'outputs/组会汇报提纲.md',
        kind: 'file',
        createdAt: now - 1_200_000,
      },
    ],
    projects: [
      {
        id: 'p1',
        name: '自修复聚氨酯性能预测',
        stage: '特征工程',
        next: '补做分组交叉验证',
        blocker: 'MEK 200 次截尾数据待确认',
        status: 'active',
        updatedAt: 1,
      },
      {
        id: 'p2',
        name: '组会汇报',
        stage: '写提纲',
        next: '补齐 R² 通俗解释',
        blocker: '',
        status: 'active',
        updatedAt: 1,
      },
    ],
    notes: [
      { id: 'n1', text: '汇报时先讲业务问题，再讲 R² 的数学上限。', tags: ['组会'], createdAt: 1, updatedAt: 100 },
      { id: 'n2', text: 'FTIR 内标峰归一化后，特征方差明显更稳定。', tags: ['FTIR'], createdAt: 1, updatedAt: 90 },
    ],
    metrics: {
      schemaVersion: 1,
      firstTaskSuccessRate: 0.86,
      takeoverRate: 0.12,
      recoveredAfterFailureRate: 0.5,
      automaticRecoveryRate: 0.3,
      invalidToolCalls: 2,
      duplicateToolCalls: 1,
      capabilitySelectionFailures: 0,
      durationMs: 12000,
      modelCalls: 28,
      costUsd: 0.34,
      experienceReviewCostUsd: 0.02,
      experienceReviewCount: 2,
    },
    experience: {
      schemaVersion: 1,
      reviewCount: 0,
      negativeReviews: 0,
      averageScore: null,
      undecidedFindings: 0,
      openFindings: 0,
      findings: [],
      recentReviews: [],
    },
  };
}

function emptySummary(): WorkbenchSummary {
  const summary = makeSummary();
  return {
    ...summary,
    overdue: [],
    todayItems: [],
    upcoming: [],
    unscheduled: [],
    pendingAutomations: [],
    recentRuns: [],
    artifacts: [],
    projects: [],
    notes: [],
  };
}

async function openWorkbench(page: Page) {
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page.getByTestId('workbench-home')).toBeVisible();
}

async function checkAccessibility(page: Page) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }));
  });
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('今日案头按时间分组展示，焦点条可轮换且编辑保留原有字段', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  let summary = makeSummary();
  const patches: Record<string, unknown>[] = [];
  await page.route('**/api/workbench/summary*', (route) => route.fulfill({ json: summary }));
  await page.route('**/api/items/*', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    patches.push(body);
    const id = new URL(route.request().url()).pathname.split('/').pop();
    if (id && body.title) {
      summary = {
        ...summary,
        overdue: summary.overdue.map((entry) =>
          entry.id === id ? { ...entry, title: String(body.title), note: String(body.note ?? '') } : entry,
        ),
      };
    }
    return route.fulfill({ json: { item: { id } } });
  });
  await openWorkbench(page);

  await expect(page.getByTestId('workbench-home')).toContainText('2026 · 今日案头');
  await expect(page.getByTestId('workbench-home')).toContainText('十二月');
  await expect(page.getByTestId('workbench-home')).toContainText('周三');
  await expect(page.getByTestId('workbench-home')).toContainText('逾期 1 件，今天 2 件，后面排了 2 件，另有 1 件未排期。');
  const focus = page.getByTestId('workbench-focus');
  await expect(focus).toContainText('补交上周实验周报');
  await focus.getByRole('button', { name: '换一件' }).click();
  await expect(focus).toContainText('整理组会汇报提纲');
  await focus.getByRole('button', { name: '换一件' }).click();
  await expect(focus).toContainText('核对 MEK 实验记录');

  const groupIds = await page
    .locator('[data-testid^="workbench-group-"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')));
  expect(groupIds).toEqual(['workbench-group-overdue', 'workbench-group-today', 'workbench-group-upcoming', 'workbench-group-unscheduled']);
  await expect(page.getByTestId('workbench-todo')).toContainText('共 6 件');
  const overdueRow = page.getByTestId('workbench-item').filter({ hasText: '补交上周实验周报' });
  await overdueRow.hover();
  await overdueRow.getByRole('button', { name: '编辑 补交上周实验周报' }).click();
  await page.getByLabel('事项', { exact: true }).fill('补交上周实验周报（修订）');
  await page.getByLabel('备注', { exact: true }).fill('已补充结论');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByTestId('workbench-item').filter({ hasText: '补交上周实验周报（修订）' })).toBeVisible();
  expect(patches[0]).toMatchObject({ revision: 1, title: '补交上周实验周报（修订）', note: '已补充结论' });

  await expect(page.getByTestId('workbench-projects')).toContainText('项目脉搏');
  await expect(page.getByTestId('workbench-projects')).toContainText('卡在：MEK 200 次截尾数据待确认');
  await expect(page.getByTestId('workbench-artifacts')).toContainText('MEK_特征分析.md');
  await expect(page.getByTestId('workbench-notes')).toContainText('#组会');

  const checkup = page.getByTestId('system-checkup');
  await expect(checkup).not.toHaveAttribute('open', '');
  await checkup.locator('summary').click();
  await expect(page.getByTestId('experience-findings')).toBeVisible();
});

test('完成事项、添加事项、确认自动化与执行任务走真实接口契约', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  let summary = makeSummary();
  const patches: Record<string, unknown>[] = [];
  const confirms: Record<string, unknown>[] = [];
  let posted: Record<string, unknown> | undefined;
  let executed: { url: string; body: Record<string, unknown>; key: string | undefined } | undefined;
  await page.route('**/api/workbench/summary*', (route) => route.fulfill({ json: summary }));
  await page.route('**/api/items/i1/execute', (route) => {
    executed = { url: route.request().url(), body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] };
    return route.fulfill({ status: 202, json: { sessionId: 'task-session' } });
  });
  await page.route('**/api/items/*', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    patches.push(body);
    summary = { ...summary, overdue: summary.overdue.filter((entry) => entry.id !== 'i3') };
    return route.fulfill({ json: { item: { id: 'i3' } } });
  });
  await page.route('**/api/automations/a1/confirm', (route) => {
    confirms.push(route.request().postDataJSON());
    summary = { ...summary, pendingAutomations: summary.pendingAutomations.filter((entry) => entry.id !== 'a1') };
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/items', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posted = route.request().postDataJSON();
    summary = {
      ...summary,
      todayItems: [...summary.todayItems, item('new-item', String(posted?.title), { due: TODAY })],
    };
    return route.fulfill({ json: { item: { id: 'new-item', title: posted?.title } } });
  });
  await openWorkbench(page);

  const focus = page.getByTestId('workbench-focus');
  await expect(focus).toContainText('补交上周实验周报');
  await focus.getByRole('button', { name: '完成 补交上周实验周报' }).click();
  await expect(page.getByTestId('workbench-group-overdue')).toHaveCount(0);
  await expect(focus).toContainText('整理组会汇报提纲');
  expect(patches[0]).toMatchObject({ revision: 1, lifecycle: 'done' });
  await expect(page.locator('[data-sonner-toast]')).toContainText('已完成一件');

  const automations = page.getByTestId('workbench-automations');
  await expect(automations).toContainText('每周项目进展汇总');
  await automations.getByRole('button', { name: '确认', exact: true }).first().click();
  await expect(automations).not.toContainText('每周项目进展汇总');
  expect(confirms[0]).toEqual({ revision: 1 });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '自动化已确认' })).toBeVisible();

  await page.getByLabel('新增事项').fill('整理明天会议资料');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByTestId('workbench-item').filter({ hasText: '整理明天会议资料' })).toBeVisible();
  expect(posted).toMatchObject({ title: '整理明天会议资料' });
  expect(posted?.timeZone).toBeTruthy();
  expect(posted?.operationId).toBeTruthy();

  const runs = page.getByTestId('workbench-runs');
  await expect(runs).toContainText('刚才的进展');
  await expect(runs).toContainText('执行完成');
  await expect(runs).toContainText('失败');
});

test('焦点条执行当前事项会调用执行接口并进入对应会话', async ({ page }) => {
  await setupTaskPage(page);
  const summary = makeSummary();
  let executed: Record<string, unknown> | undefined;
  await page.route('**/api/workbench/summary*', (route) => route.fulfill({ json: summary }));
  await page.route('**/api/items/i3/execute', (route) => {
    executed = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ status: 202, json: { sessionId: 'task-session' } });
  });
  await openWorkbench(page);
  await page.getByTestId('workbench-focus').getByRole('button', { name: '交给 maharness 执行：补交上周实验周报' }).click();
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  expect(executed).toMatchObject({ revision: 1, newAttempt: false });
});

test('空状态引导记下一件事或去对话，且不显示空分组', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workbench/summary*', (route) => route.fulfill({ json: emptySummary() }));
  await openWorkbench(page);
  await expect(page.getByTestId('workbench-home')).toContainText('今天没有排期，桌面很干净。');
  await expect(page.getByTestId('workbench-focus')).toContainText('今天还没有安排');
  await expect(page.locator('[data-testid^="workbench-group-"]')).toHaveCount(0);
  await expect(page.getByTestId('workbench-todo')).toContainText('今天没有待办');
  await expect(page.getByTestId('workbench-automations')).toContainText('暂无需要确认的自动化');
  await expect(page.getByTestId('workbench-runs')).toContainText('还没有运行记录。');
  await page.getByTestId('workbench-focus').getByRole('button', { name: '记一件事' }).click();
  await expect(page.getByLabel('新增事项')).toBeFocused();
  await page.getByTestId('workbench-focus').getByRole('button', { name: '去对话里拆解今天' }).click();
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
});

test('加载骨架、错误重试与恢复状态', async ({ page }) => {
  await setupTaskPage(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failing = true;
  let succeeded = 0;
  await page.route('**/api/workbench/summary*', async (route) => {
    if (failing) {
      await gate;
      return route.fulfill({ status: 503, json: { error: '工作台服务不可用' } });
    }
    succeeded += 1;
    return route.fulfill({ json: makeSummary() });
  });
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page.getByTestId('workbench-loading')).toBeVisible();
  release();
  await expect(page.getByText('工作台暂时不可用')).toBeVisible();
  await expect(page.getByText('工作台服务不可用').first()).toBeVisible();
  failing = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByTestId('workbench-home')).toBeVisible();
  expect(succeeded).toBeGreaterThan(0);
});

test('响应式、明暗主题与可访问性通过，并保留三档截图', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  await page.route('**/api/workbench/summary*', (route) => route.fulfill({ json: makeSummary() }));
  await openWorkbench(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('workbench-1440-light.png') });
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: testInfo.outputPath('workbench-1440-dark.png') });
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
    document.documentElement.dataset.theme = 'light';
  });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByTestId('workbench-home')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('workbench-768.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('workbench-home')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('workbench-390.png') });
});
