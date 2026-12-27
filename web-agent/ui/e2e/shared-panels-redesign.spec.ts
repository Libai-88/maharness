/**
 * shared-panels-redesign.spec.ts —— 共享浮层 / 嵌块三件验收（2026-12-18）
 *
 * A. 分卷签（ProjectPicker）：触发签、下拉选中左缘条、新卷登记卡 01/02 编号与幽灵浏览按钮；
 * B. 检验单（.rd-sheet）：判定头、01–0N 编号检验项、折子箭头、附件签、回滚凭单与回滚核对单；
 * C. 权限闸板（PluginDevSection）：.pd-board 读数条、工具/依赖闸位与 :has(:checked) 点亮。
 * 每块含 1440 定妆照与 axe serious/critical 扫描。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { RunInfo } from '../src/run-api';
import { setupTaskPage } from './run-fixture';
import { securityCenterFixture } from './security-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOT_DIR = 'D:/Temp/shared-acceptance-2026-12-18';
mkdirSync(SHOT_DIR, { recursive: true });

type AxeViolation = { id: string; impact: string | null; nodes: { html: string }[] };

async function axeSerious(page: Page, target: Locator): Promise<AxeViolation[]> {
  await page.addScriptTag({ content: axeSource });
  const element = await target.elementHandle();
  if (!element) throw new Error('axe target missing');
  return page.evaluate(async (node) => {
    const axe = (window as unknown as { axe: { run: (el: Element) => Promise<{ violations: AxeViolation[] }> } }).axe;
    const result = await axe.run(node);
    return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  }, element);
}

function violationsText(violations: AxeViolation[]): string[] {
  return violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`);
}

const project = (id: string, name: string, pathValue: string, current = false) => ({ id, name, path: pathValue, current });

async function setupProjects(page: Page) {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({ json: [project('p1', '项目一', 'D:/demo/one', true), project('p2', '项目二', 'D:/demo/two')] }),
  );
  await page.route('**/api/sessions*', (route) =>
    route.fulfill({
      json: [
        { id: 's1', title: '项目一对话', model: 'e2e-model', provider: 'e2e-provider', workspaceId: 'p1', createdAt: 1, updatedAt: 2 },
        { id: 's2', title: '项目二对话', model: 'e2e-model', provider: 'e2e-provider', workspaceId: 'p2', createdAt: 2, updatedAt: 1 },
      ],
    }),
  );
  await page.reload();
  const desktopState = await page
    .locator('[data-slot="sidebar"][data-state]')
    .first()
    .getAttribute('data-state', { timeout: 1200 })
    .catch(() => null);
  if (desktopState === null) {
    await page.locator('[data-slot="sidebar-trigger"]').first().click();
  } else {
    await expect(page.getByTitle('项目一对话')).toHaveCount(1);
    if (desktopState !== 'expanded') await page.locator('[data-slot="sidebar-trigger"]').first().click();
  }
  await expect(page.getByTitle('项目一对话')).toBeVisible();
}

test.describe('分卷签 · 工作区选择', () => {
  test('1440 浅色：触发签、下拉左缘条与新卷登记卡', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupProjects(page);
    const row = page.locator('.pp-row');
    await expect(row).toBeVisible();
    const trigger = page.getByLabel('会话工作区');
    await expect(trigger).toHaveClass(/pp-vol/);
    await expect(row.getByRole('button', { name: '新建工作区', exact: true })).toHaveClass(/pp-new/);
    await trigger.click();
    const list = page.locator('.pp-list');
    await expect(list).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'picker-open-1440-light.png') });
    await page.getByRole('option', { name: '项目二', exact: true }).click();
    await expect(page.getByTitle('项目二对话')).toBeVisible();
    await expect(page.getByTitle('项目一对话')).toHaveCount(0);

    await row.getByRole('button', { name: '新建工作区', exact: true }).click();
    const card = page.locator('.pp-card');
    await expect(card).toBeVisible();
    await expect(card.locator('.pp-field')).toHaveCount(2);
    await expect(card.getByLabel('工作区名称')).toBeVisible();
    await expect(card.getByLabel('工作区文件夹')).toBeVisible();
    await expect(card.getByRole('button', { name: '浏览文件夹', exact: true })).toHaveClass(/pp-browse/);
    const submit = card.getByRole('button', { name: '创建工作区', exact: true });
    await expect(submit).toBeDisabled();
    const generated = await card
      .locator('.pp-field')
      .first()
      .evaluate((el) => getComputedStyle(el, '::before').content);
    expect(generated).toContain('counter(pp-step)');
    await card.getByLabel('工作区名称').fill('新卷');
    await page.screenshot({ path: path.join(SHOT_DIR, 'picker-dialog-1440-light.png') });
    const violations = await axeSerious(page, card);
    expect(violationsText(violations)).toEqual([]);
  });

  test('1440 深色：下拉与登记卡定妆照', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('maharness-theme', 'dark');
      localStorage.setItem('maharness-brand', 'moss');
    });
    await setupProjects(page);
    const row = page.locator('.pp-row');
    const color = await row.evaluate((el) => getComputedStyle(el).getPropertyValue('--pp-ink').trim());
    expect(color).toBe('#e6e0d3');
    await page.getByLabel('会话工作区').click();
    await expect(page.locator('.pp-list')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'picker-open-1440-dark.png') });
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: '新建工作区', exact: true }).click();
    await expect(page.locator('.pp-card')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'picker-dialog-1440-dark.png') });
  });

  test('390 窄屏：登记卡无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupProjects(page);
    await page.getByRole('button', { name: '新建工作区', exact: true }).click();
    await expect(page.locator('.pp-card')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, 'picker-dialog-390.png') });
  });
});

const RUN: RunInfo = {
  id: 'run-sheet',
  sessionId: 'task-session',
  objective: '验收检验单排版与回滚凭单',
  providerId: 'e2e-provider',
  model: 'e2e-model',
  status: 'failed',
  cost: 0.1234,
  tokensIn: 20,
  tokensOut: 8,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  authorization: { workspace: 'fixture', profile: 'standard', readOnly: false, revision: 0 },
  budgetPolicy: 'enforce',
  budgetUsd: 2,
  deadlineAt: 1_700_000_900_000,
  verification: { type: 'task_partial' },
  problem: { code: 'REPEATED_TOOL_CALL', stage: 'tool', hint: '连续 3 次相同调用，已暂停' },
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
};

async function openRunSheet(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await setupTaskPage(page);
  await page.route('**/api/v2/runs', (route) => route.fulfill({ json: [RUN] }));
  await page.route('**/api/v2/runs/run-sheet', (route) => route.fulfill({ json: RUN }));
  await page.route('**/api/v2/runs/run-sheet/children', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/runs/run-sheet/tools', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/runs/run-sheet/inputs', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/runs/run-sheet/artifacts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/runs/run-sheet/model-calls?offset=0', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/runs/run-sheet/plugins', (route) =>
    route.fulfill({ json: { plugins: [], grant: { enabled: true, permissions: [], dependencies: [] } } }),
  );
  await page.route('**/api/v2/runs/run-sheet/file-turns', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        retentionTurns: 20,
        turns: [
          { turn: 0, startedAt: 1, endedAt: 2, files: 3, changedFiles: 3, complete: true, restorable: true },
          { turn: 1, startedAt: 3, endedAt: 4, files: 1, changedFiles: 1, complete: false, restorable: false, reason: '快照不完整' },
        ],
      },
    }),
  );
  await page.route('**/api/v2/runs/run-sheet/file-rewind', (route) =>
    route.fulfill({
      json: {
        ok: true,
        dryRun: true,
        restored: 2,
        merged: 1,
        deleted: 1,
        plan: {
          runId: RUN.id,
          turn: 0,
          baselineTurn: -1,
          complete: true,
          conflicts: [],
          skipped: [],
          changes: [
            { path: 'src/a.ts', action: 'restore' },
            { path: 'src/b.ts', action: 'restore', mode: 'merge' },
            { path: 'src/c.ts', action: 'delete' },
          ],
        },
      },
    }),
  );
  await page.goto('/?view=runs');
  await expect(page.locator('[data-slot="card-title"]').filter({ hasText: RUN.objective })).toBeVisible();
  await page.getByRole('button', { name: '诊断与子任务' }).click();
  const sheet = page.locator('.rd-sheet[data-testid="run-diagnostics"]');
  await expect(sheet).toBeVisible();
  return sheet;
}

test.describe('检验单 · 运行详情家族', () => {
  test('1440 浅色：判定头、编号检验项、附件签、回滚凭单与核对单', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sheet = await openRunSheet(page);
    const verdict = sheet.locator('.rd-verdict');
    await expect(verdict).toBeVisible();
    expect(await verdict.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('2px');
    await expect(sheet.getByTestId('run-inspector-summary')).toBeVisible();
    await expect(verdict.locator('.rd-meta-part')).toHaveCount(5);
    await expect(verdict.locator('.rd-metrics dt')).toHaveCount(4);
    await expect(verdict.locator('.rd-issue')).toContainText('失败归因：REPEATED_TOOL_CALL');
    const firstNumber = await sheet
      .locator('> section > h3')
      .first()
      .evaluate((el) => getComputedStyle(el, '::before').content);
    expect(firstNumber).toContain('counter(rd-item');
    await expect(sheet.locator('details > summary').first()).toBeVisible();
    await expect(sheet.locator('.rd-hint').first()).toContainText('回滚只恢复工作区文件');
    const turns = sheet.locator('.rd-turn');
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0).locator('.rd-turn-index')).toHaveText('第 1 轮');
    await expect(turns.nth(1).locator('.rd-turn-reason')).toHaveText('快照不完整');
    await page.screenshot({ path: path.join(SHOT_DIR, 'run-sheet-1440-light.png'), fullPage: true });
    const lightViolations = await axeSerious(page, sheet);
    expect(violationsText(lightViolations)).toEqual([]);

    await turns.nth(0).getByRole('button', { name: '回滚到此轮之前' }).click();
    const dialog = page.locator('.rd-sheet.rd-rewind');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('回滚第 1 轮之前的文件？');
    await expect(dialog).toContainText('将恢复 2 个文件（其中 1 个会保留你的改动按行合并），删除 1 个文件。对话和断点不会回退。');
    await expect(dialog.locator('.rd-changes li[data-action="restore"]')).toContainText('恢复 src/a.ts');
    await expect(dialog.locator('.rd-changes li[data-action="merge"]')).toContainText('合并恢复 src/b.ts');
    await expect(dialog.locator('.rd-changes li[data-action="delete"]')).toContainText('删除 src/c.ts');
    await expect(dialog.getByRole('button', { name: '确认回滚', exact: true })).toBeEnabled();
    await page.screenshot({ path: path.join(SHOT_DIR, 'run-sheet-rewind-1440-light.png') });
    const dialogViolations = await axeSerious(page, dialog);
    expect(violationsText(dialogViolations)).toEqual([]);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('1440 深色：检验单定妆照与 axe', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sheet = await openRunSheet(page, 'dark');
    expect(await sheet.evaluate((el) => getComputedStyle(el).getPropertyValue('--rd-paper').trim())).toBe('#211f1b');
    await page.screenshot({ path: path.join(SHOT_DIR, 'run-sheet-1440-dark.png'), fullPage: true });
    const violations = await axeSerious(page, sheet);
    expect(violationsText(violations)).toEqual([]);
  });
});

test('权限闸板：读数条、工具与依赖闸位，选中态点亮闸灯', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupTaskPage(page);
  const security = securityCenterFixture();
  await page.route('**/api/security/center', (route) => route.fulfill({ json: security.center }));
  await page.route('**/api/security/audit**', (route) => route.fulfill({ json: security.auditPage }));
  let permission = {
    workspace: 'D:/workspace',
    profile: 'standard',
    revision: 0,
    pluginDevelopment: { enabled: true, permissions: ['workspace.read', 'workspace.write', 'network'], dependencies: ['demo-dep'] },
    allowedPluginDependencies: ['demo-dep'],
  };
  await page.route('**/api/v2/workspace/permissions', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { enabled?: boolean; permissions?: string[]; dependencies?: string[] };
      permission = {
        ...permission,
        revision: permission.revision + 1,
        pluginDevelopment: { enabled: Boolean(body.enabled), permissions: body.permissions ?? [], dependencies: body.dependencies ?? [] },
      };
    }
    return route.fulfill({ json: permission });
  });
  await page.route('**/api/v2/workspace/plugin-development', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { enabled?: boolean; permissions?: string[]; dependencies?: string[] };
      permission = {
        ...permission,
        revision: permission.revision + 1,
        pluginDevelopment: { enabled: Boolean(body.enabled), permissions: body.permissions ?? [], dependencies: body.dependencies ?? [] },
      };
    }
    return route.fulfill({ json: permission });
  });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '权限与审计', exact: true }).click();
  const board = page.locator('.pd-board');
  await expect(board).toBeVisible();
  await expect(board.locator('.pd-board-kicker')).toHaveText('开发闸板 · 工具闸位');
  await expect(board.locator('.pd-gate')).toHaveCount(4);
  await expect(board).toContainText('有效工具权限：workspace.read、workspace.write、network。外部依赖：demo-dep。');
  const network = board.locator('.pd-gate').filter({ hasText: '网络工具' });
  const process = board.locator('.pd-gate').filter({ hasText: '进程工具' });
  const lampOn = await network.locator('[data-slot="field-label"]').evaluate((el) => getComputedStyle(el, '::before').boxShadow);
  expect(lampOn).not.toBe('none');
  await board.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOT_DIR, 'perm-board-1440-light.png') });
  const violations = await axeSerious(page, board);
  expect(violationsText(violations)).toEqual([]);
  await process.getByRole('switch').click();
  await expect(process.getByRole('switch')).toBeChecked();
  await expect.poll(() => permission.pluginDevelopment.permissions).toContain('process');
});
