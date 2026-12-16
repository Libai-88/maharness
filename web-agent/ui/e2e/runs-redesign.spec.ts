import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ModelCall, ModelInput, RunArtifact, RunInfo, RunTool } from '../src/run-api';
import { setupTaskPage } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const authorization = { workspace: 'fixture', profile: 'standard' as const, readOnly: false, revision: 0 };
const round = (value: string) => new Date(value).getTime();

const active: RunInfo = {
  id: 'run-active-0712',
  sessionId: 'session-weekly',
  objective: '整理本周实验记录，汇总 12 组拉伸数据并起草周报',
  providerId: 'moss-lab',
  model: 'moss-1',
  status: 'running',
  cost: 0.018,
  tokensIn: 1840,
  tokensOut: 420,
  createdAt: round('2026-12-17T09:42:00+08:00'),
  updatedAt: round('2026-12-17T09:48:00+08:00'),
  budgetPolicy: 'enforce',
  budgetUsd: 2,
  authorization,
};

const failed: RunInfo = {
  id: 'run-failed-1103',
  sessionId: 'session-review',
  objective: '检查第 3 批涂层样品的 MEK 回归结果，并核对缺失的 200 次截尾记录',
  status: 'failed',
  providerId: 'moss-lab',
  model: 'moss-1',
  cost: 0.0642,
  tokensIn: 6120,
  tokensOut: 1830,
  createdAt: round('2026-12-17T08:18:00+08:00'),
  updatedAt: round('2026-12-17T08:27:00+08:00'),
  reworkOfRunId: 'run-original-1102',
  harnessProfile: 'freehand',
  agentMode: 'minimal',
  usageStatus: 'estimated',
  budgetPolicy: 'enforce',
  budgetUsd: 2,
  deadlineAt: round('2026-12-17T09:18:00+08:00'),
  verification: { type: 'task_partial' },
  problem: { code: 'REPEATED_TOOL_CALL', stage: 'tool', hint: '连续 3 次相同调用，已自动暂停' },
  answer:
    '已完成 12 组样品中 9 组的匹配，发现 `batch-03` 有 3 条记录缺少截尾字段。\n\n- 缺失记录：`sample-031`、`sample-034`、`sample-037`\n- 建议先补齐原始台账，再重跑回归',
  error: '连续 3 次相同工具调用，已自动暂停；请补齐截尾记录后重新运行。',
  ruleResolution: {
    schemaVersion: 1,
    applied: [
      {
        id: 'persona:document-rules',
        label: '文档规则',
        source: 'runtime',
        scope: 'run',
        priority: 1,
        trust: 'core',
        contentHash: 'h1',
        active: true,
      },
    ],
    ignored: [
      {
        id: 'persona:mcp-rules',
        label: 'MCP 规则',
        source: 'runtime',
        scope: 'run',
        priority: 1,
        trust: 'core',
        contentHash: 'h2',
        active: false,
      },
    ],
    conflicts: [],
  },
  capabilityResolution: {
    selected: ['files'],
    tools: ['read_file', 'edit_file'],
    reason: '目标与工具匹配',
    conflicts: [],
  },
  authorization,
};

const completed: RunInfo = {
  id: 'run-done-0926',
  sessionId: 'session-notes',
  objective: '把组会纪要整理成三段提纲并列出待办',
  status: 'completed',
  providerId: 'moss-lab',
  model: 'moss-1',
  cost: 0.0094,
  tokensIn: 980,
  tokensOut: 310,
  createdAt: round('2026-12-16T15:05:00+08:00'),
  updatedAt: round('2026-12-16T15:08:00+08:00'),
  verification: { type: 'task_verified' },
  answer: '纪要已整理为「结论 / 分歧 / 下一步」三段提纲，待办已同步到今日案头。',
  authorization,
};

const interrupted: RunInfo = {
  id: 'run-paused-0651',
  sessionId: 'session-photos',
  objective: '核对修复后的 T 弯测试照片并归档',
  status: 'interrupted',
  providerId: 'moss-lab',
  model: 'moss-1',
  cost: 0.021,
  tokensIn: 2140,
  tokensOut: 520,
  createdAt: round('2026-12-16T11:30:00+08:00'),
  updatedAt: round('2026-12-16T11:36:00+08:00'),
  error: '任务已暂停',
  authorization,
};

const otherModel: RunInfo = {
  id: 'run-other-0508',
  sessionId: 'session-citations',
  objective: '整理文献引用格式，统一为 GB/T 7714 条目',
  status: 'completed',
  providerId: 'backup',
  model: 'backup-1',
  cost: 0.004,
  tokensIn: 440,
  tokensOut: 160,
  createdAt: round('2026-12-15T18:22:00+08:00'),
  updatedAt: round('2026-12-15T18:24:00+08:00'),
  authorization,
};

const child: RunInfo = {
  ...failed,
  id: 'run-failed-1103-child',
  parentId: failed.id,
  objective: '补齐截尾字段并重跑第 3 批回归',
  status: 'completed',
  error: undefined,
  answer: '已补齐。',
  verification: { type: 'task_verified' },
};

const tools: RunTool[] = [
  { id: 't1', name: 'read_file', status: 'succeeded', argsSummary: 'data/batch-03.csv', sideEffect: 'read', sideEffectOutcome: 'none' },
  {
    id: 't2',
    name: 'edit_file',
    status: 'succeeded',
    argsSummary: 'reports/mek-check.md',
    sideEffect: 'write',
    sideEffectOutcome: 'applied',
  },
  {
    id: 't3',
    name: 'powershell',
    status: 'failed',
    argsSummary: 'python check_censored.py',
    sideEffect: 'write',
    sideEffectOutcome: 'not_started',
  },
  {
    id: 't4',
    name: 'http_fetch',
    status: 'unknown',
    argsSummary: 'GET https://example.test/log',
    sideEffect: 'external',
    sideEffectOutcome: 'unknown',
  },
  {
    id: 't5',
    name: 'apply_patch',
    status: 'started',
    argsSummary: 'reports/mek-check.md',
    sideEffect: 'write',
    sideEffectOutcome: 'not_started',
  },
];

const inputs: ModelInput[] = [
  {
    id: 'input-1',
    turn: 3,
    providerId: 'moss-lab',
    model: 'moss-1',
    createdAt: failed.updatedAt,
    usage: { inputTokens: 2040, window: 200000, outputReserve: 4000, outputLimitSource: 'model' },
    diagnostics: {
      messageTokens: 1260,
      toolTokens: 780,
      sources: [],
      fingerprint: 'fp',
      measurement: 'tokenizer',
      resumedFromTurn: 2,
    },
    messages: [],
    tools: [],
  },
];

const calls: ModelCall[] = [
  {
    id: 'call-1',
    purpose: 'agent',
    providerId: 'moss-lab',
    model: 'moss-1',
    status: 'succeeded',
    usageStatus: 'reported',
    priceSource: 'model',
    inputEstimate: 0,
  },
  {
    id: 'call-2',
    purpose: 'agent',
    providerId: 'moss-lab',
    model: 'moss-1',
    status: 'failed',
    usageStatus: 'reported',
    priceSource: 'model',
    inputEstimate: 0,
  },
];

const artifacts: RunArtifact[] = [
  {
    id: 'a1',
    runId: failed.id,
    callId: 'call-1',
    kind: 'file',
    label: 'MEK 第3批核对清单.md',
    ref: 'reports/mek-check.md',
    metadata: { status: 'draft', format: 'md', count: 4 },
    createdAt: failed.updatedAt,
  },
  {
    id: 'a2',
    runId: failed.id,
    callId: 'call-2',
    kind: 'file',
    label: '第3批异常记录.xlsx',
    ref: 'data/batch-03-outliers.xlsx',
    metadata: { status: 'final', format: 'xlsx', count: 1 },
    createdAt: failed.updatedAt,
  },
];

const reviewableRuns = () => [active, failed, completed, interrupted, otherModel];

async function setup(page: Page, runs: RunInfo[]) {
  await setupTaskPage(page);
  await page.route('**/api/v2/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v2/runs') return route.fulfill({ json: runs });
    const match = path.match(/^\/api\/v2\/runs\/([^/]+)(?:\/([^/]+))?$/);
    if (!match) return route.fulfill({ json: [] });
    const [, id, sub] = match;
    const run = runs.find((item) => item.id === id) ?? (id === child.id ? child : undefined);
    if (!run) return route.fulfill({ status: 404, json: { error: '任务不存在' } });
    if (!sub) return route.fulfill({ json: run });
    if (sub === 'artifacts') return route.fulfill({ json: id === failed.id ? artifacts : [] });
    if (sub === 'children') return route.fulfill({ json: id === failed.id ? [child] : [] });
    if (sub === 'tools') return route.fulfill({ json: id === failed.id ? tools : [] });
    if (sub === 'inputs') return route.fulfill({ json: id === failed.id ? inputs : [] });
    if (sub === 'model-calls') return route.fulfill({ json: id === failed.id ? calls : [] });
    if (sub === 'plugins') return route.fulfill({ json: { plugins: [], grant: { enabled: true, permissions: [], dependencies: [] } } });
    return route.fulfill({ json: [] });
  });
  await page.route('**/api/items', (route) =>
    route.fulfill({
      json: {
        items: [{ id: 'item-batch-03', title: '补齐 batch-03 截尾记录', executionSessionId: 'session-review' }],
        projects: [],
      },
    }),
  );
  await page.route('**/api/experience/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/estimate')) {
      return route.fulfill({
        json: {
          providerId: 'moss-lab',
          model: 'moss-1',
          originalProviderId: 'moss-lab',
          originalModel: 'moss-1',
          crossModel: false,
          available: true,
          requiresExplicitModel: false,
          scope: 'run',
          path: 'fast',
          inputTokenLimit: 3000,
          outputTokenLimit: 800,
          totalTokenLimit: 3800,
          estimatedCostUsd: 0.001,
          costSource: 'configured',
          runCount: 1,
        },
      });
    }
    if (path.endsWith('/reviews')) return route.fulfill({ json: { reviews: [] } });
    return route.fulfill({ json: { findings: [] } });
  });
}

async function openRuns(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await setup(page, reviewableRuns());
  await page.goto('/?view=runs');
  await expect(page.getByRole('heading', { level: 1, name: '运行记录' })).toBeVisible();
}

async function checkAccessibility(page: Page) {
  await expect
    .poll(() =>
      page
        .locator('[data-sonner-toast][data-removed="false"]')
        .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).opacity === '1')),
    )
    .toBe(true);
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[] }> };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'serious' || item.impact === 'critical')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    scroll: (() => {
      const viewport = document.querySelector('.runs-clear [data-slot="scroll-area-viewport"]');
      return viewport ? viewport.scrollWidth - viewport.clientWidth : 0;
    })(),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.scroll).toBeLessThanOrEqual(1);
}

test('运行检修台桌面明暗主题、读数带与检视台主从联动', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openRuns(page);

  const readouts = page.locator('.runs-readouts');
  await expect(readouts).toContainText(/共\s*5\s*条/);
  await expect(readouts.locator('.runs-readout').nth(1)).toContainText(/进行中\s*1/);
  await expect(readouts.locator('.runs-readout').nth(2)).toContainText(/需关注\s*2/);
  await expect(page.locator('.runs-ticket')).toHaveCount(5);
  await expect(page.locator('.runs-ticket-ordinal')).toHaveText(['01', '02', '03', '04', '05']);
  await expect(page.getByTestId('run-inspector-idle')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('runs-1440-light.png') });

  const failedTicket = page.locator('.runs-ticket').filter({ hasText: '检查第 3 批涂层样品' });
  await expect(failedTicket.locator('.runs-ticket-time')).toBeVisible();
  await expect(failedTicket.getByTestId('run-file')).toHaveCount(2);
  await expect(failedTicket).toContainText('关联事项：补齐 batch-03 截尾记录');
  await failedTicket.getByRole('button', { name: '诊断与子任务' }).click();

  await expect(failedTicket).toHaveAttribute('data-selected', 'true');
  await expect(failedTicket.getByText('正在检视')).toBeVisible();
  const dock = page.getByTestId('run-inspector-dock');
  await expect(dock).toHaveAttribute('data-active', 'true');
  await expect(dock.getByTestId('run-inspector-summary')).toContainText('机器验收部分通过');
  await expect(dock.getByTestId('run-diagnostics')).toBeVisible();
  expect(await dock.evaluate((element) => getComputedStyle(element).position)).toBe('sticky');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('runs-inspector-selected-1440.png') });

  await dock.getByRole('button', { name: '关闭详情' }).click();
  await expect(page.getByTestId('run-inspector-idle')).toBeVisible();
  await expect(page.getByTestId('run-diagnostics')).toHaveCount(0);
  await expect(failedTicket).toHaveAttribute('data-selected', 'false');

  await failedTicket.getByRole('button', { name: '诊断与子任务' }).click();
  await expect(dock.getByTestId('run-inspector-summary')).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(300);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('runs-inspector-dark-1440.png') });
  await page.locator('.runs-clear [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));
  await page.waitForTimeout(200);
  await page.screenshot({ path: testInfo.outputPath('runs-1440-dark.png') });
});

test('复盘席勾选计数、同模型约束与已选样式', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openRuns(page);
  const seat = page.locator('.runs-seat');
  await expect(seat.getByRole('heading', { level: 2, name: 'AI 用户复盘' })).toBeVisible();
  await expect(seat.locator('.runs-seat-count')).toHaveText('已选 0 / 10');
  await expect(seat.getByText('尚未生成 AI 用户复盘。复盘只由你主动触发。')).toBeVisible();
  await expect(page.getByTestId('experience-review')).toHaveCount(0);

  const checkboxes = page.getByRole('checkbox');
  await checkboxes.first().check();
  await expect(seat.locator('.runs-seat-count')).toHaveText('已选 1 / 10');
  await expect(seat.locator('.runs-ballot').first()).toHaveAttribute('data-checked', 'true');
  await expect(page.getByTestId('experience-review')).toBeVisible();
  const backupBallot = seat.locator('.runs-ballot').filter({ hasText: '整理文献引用格式' });
  await expect(backupBallot.getByRole('checkbox')).toBeDisabled();
  await expect(backupBallot).toHaveAttribute('data-disabled', 'true');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('runs-review-seat-1440.png') });

  await checkboxes.first().uncheck();
  await expect(seat.locator('.runs-seat-count')).toHaveText('已选 0 / 10');
  await expect(page.getByTestId('experience-review')).toHaveCount(0);
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`${width}px 单栏流水、检视台定位与无横向溢出`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await openRuns(page);
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`runs-${width}.png`) });

    const failedTicket = page.locator('.runs-ticket').filter({ hasText: '检查第 3 批涂层样品' });
    await failedTicket.getByRole('button', { name: '诊断与子任务' }).click();
    await expect(page.getByTestId('run-diagnostics')).toBeVisible();
    const dock = page.getByTestId('run-inspector-dock');
    await expect(dock).toHaveAttribute('data-active', 'true');
    await expect
      .poll(() => dock.evaluate((element) => element.getBoundingClientRect().top < window.innerHeight), { timeout: 4000 })
      .toBe(true);
    await expect(page.getByTestId('run-inspector-summary')).toContainText('机器验收部分通过');
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`runs-inspector-${width}.png`) });
  });
}

test('空态保留空白台账与原文案，读数带不显示假数据', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem('maharness-theme', 'light');
    localStorage.setItem('maharness-brand', 'moss');
  });
  await setup(page, []);
  await page.goto('/?view=runs');
  await expect(page.getByTestId('runs-empty')).toBeVisible();
  await expect(page.getByText('暂无任务')).toBeVisible();
  await expect(page.getByText('会话发起的任务、子任务与运行结果将保存在这里。')).toBeVisible();
  await expect(page.locator('.runs-readouts')).toHaveCount(0);
  await expect(page.locator('.runs-seat')).toHaveCount(0);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('runs-empty-1440.png') });
});
