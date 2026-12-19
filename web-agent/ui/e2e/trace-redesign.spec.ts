/**
 * trace-redesign.spec.ts —— 会话右侧「运行轨迹」面板「走纸带」验收（2026-12-18）
 *
 * 验「走纸带」自己的可识别特征与交互：
 * 1) 标题条（计数、运行中步数、刷新/导出）、读数窗（真实/估算两种口径、步骤构成条）；
 * 2) 筛选索引行（命中计数 3 / 9、激活态）、底账折子；
 * 3) 走纸带：打孔进纸边、节点钉孔列、子任务肘线缩进、耗时刻度随耗时变长；
 * 4) 折叠/展开、错误行砖红、空态、撕口导出条；
 * 5) 390 窄屏 Sheet 去掉重复「运行轨迹」标题；reduced-motion 关闭呼吸。
 * 既有可访问名与行为（trace-step / trace-title / trace-description / 筛选 / 导出）仍由 bubble-menu 与 chat-layout 覆盖。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { installRunMocks, mockTaskEvents } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOT_DIR = 'D:/Temp/trace-acceptance-2026-12-18';
mkdirSync(SHOT_DIR, { recursive: true });

const INPUT_PLACEHOLDER = '跟 maharness 说点什么…（按 / 看命令）';
const RUN_ID = 'trace-redesign-run';

type AxeNode = { html: string; failureSummary?: string };
type AxeViolation = { id: string; impact: string | null; nodes: AxeNode[] };

/** 面板子树内的 axe 扫描：只报 serious / critical */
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

async function mockModelApis(page: Page) {
  await page.route('**/api/providers', (route) =>
    route.fulfill({
      json: [
        {
          id: 'e2e-provider',
          label: 'E2E Provider',
          baseUrl: 'http://e2e.local',
          model: 'e2e-model',
          enabled: true,
          apiKeyMasked: 'sk-***',
          hasKey: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: [{ id: 'e2e-provider@e2e-model', provider: 'e2e-provider', label: 'E2E Model', model: 'e2e-model' }] }),
  );
}

/** 9 条步骤：1 条 user_msg、2 条 system、3 条 llm_call（1 条运行中）、3 条 tool_call（1 条错误子步骤） */
function richTrace(t: number): string {
  const step = (data: Record<string, unknown>) =>
    `event: event\ndata: ${JSON.stringify({ type: 'trace.step', data: { traceId: RUN_ID, turn: 1, ts: t, ...data } })}\n\n`;
  return [
    step({ id: 'u1', type: 'user_msg', name: '用户消息', outputSummary: '整理本周项目进展', status: 'done', durationMs: 2 }),
    step({ id: 's1', type: 'system', name: 'model-route', outputSummary: '主线路 spark-x2', status: 'done', durationMs: 14 }),
    step({
      id: 'l1',
      type: 'llm_call',
      name: '规划本周进度',
      status: 'done',
      durationMs: 1840,
      tokensIn: 2480,
      tokensOut: 412,
      cost: 0.0121,
      cacheLayer: '2',
      outputSummary: '决定先读文件再汇总',
    }),
    step({
      id: 's2',
      type: 'system',
      name: '上下文压缩',
      inputSummary: 'history[3..18] · 16 条早期消息',
      outputSummary: '来源 history[3..18]；LLM 摘要压缩 16 条早期消息（2400 → 180 tokens，省 2220）',
      status: 'done',
      durationMs: 620,
    }),
    step({
      id: 't1',
      type: 'tool_call',
      name: 'run_subagent',
      outputSummary: '委派「项目周报」子任务',
      status: 'done',
      durationMs: 2310,
      toolVersion: '1.4.0',
      sideEffect: 'read',
      sideEffectOutcome: 'applied',
    }),
    step({
      id: 'c1',
      type: 'tool_call',
      parentId: 't1',
      name: 'read_file',
      outputSummary: '读取 docs/roadmap.md',
      status: 'error',
      error: '文件不存在：docs/roadmap.md',
      durationMs: 12,
    }),
    step({
      id: 'c2',
      type: 'llm_call',
      parentId: 't1',
      name: '子任务-汇总',
      outputSummary: '按内存中的进度汇总',
      status: 'done',
      durationMs: 980,
      tokensIn: 1200,
      tokensOut: 160,
      cost: 0.0043,
    }),
    step({
      id: 't2',
      type: 'tool_call',
      name: 'edit_file',
      outputSummary: '写入周报草稿',
      status: 'done',
      durationMs: 86,
      toolVersion: '1.4.0',
      sideEffect: 'write',
      sideEffectOutcome: 'applied',
    }),
    step({ id: 'l2', type: 'llm_call', name: '成稿答复', status: 'running', tokensIn: 3100, tokensOut: 0, cacheLayer: '3' }),
  ].join('');
}

const REAL_STATS = {
  trace: { steps: 9, llmCalls: 3, toolCalls: 3, totalCost: 0.0186, totalTokensIn: 6780, totalTokensOut: 572, cacheHits: 2 },
  cache: { l1Hits: 3, l2Hits: 2, l3RealTokens: 12400, l3RealMissTokens: 3100 },
  l1Enabled: true,
};

interface OpenOptions {
  theme?: 'light' | 'dark';
  stats?: typeof REAL_STATS | Record<string, unknown>;
  empty?: boolean;
}

/** 种一轮对话 → 灌入 trace 事件与统计 → 打开右侧运行轨迹面板 */
async function openTrace(page: Page, options: OpenOptions = {}): Promise<Locator> {
  await page.addInitScript((theme) => {
    localStorage.setItem('maharness-theme', theme);
    localStorage.setItem('maharness-brand', 'moss');
  }, options.theme ?? 'light');
  await installRunMocks(page);
  await mockModelApis(page);
  const body = options.empty ? '' : richTrace(Date.now() - 2500);
  await page.route('**/api/events', (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body }));
  await page.route('**/api/trace/stats', (route) => route.fulfill({ status: 200, json: options.stats ?? REAL_STATS }));
  await mockTaskEvents(page, async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
      body: [
        'event: start',
        `data: {"traceId":"${RUN_ID}"}`,
        '',
        'event: delta',
        'data: {"text":"我正在整理本周进展。"}',
        '',
        'event: done',
        'data: {"content":"我正在整理本周进展。","usage":{"input":8,"output":4},"cost":0}',
        '',
        'event: end',
        'data: {}',
        '',
      ].join('\n'),
    });
  });
  await page.goto('/');
  await page.getByPlaceholder(INPUT_PLACEHOLDER).fill('整理本周项目进展');
  await expect(page.getByTestId('send-btn')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('我正在整理本周进展。');
  await page.getByRole('button', { name: '运行轨迹面板' }).click();
  const panel = page.getByTestId('trace-panel');
  await expect(panel.getByTestId('trace-scroll')).toBeVisible();
  return panel;
}

function rowByTitle(panel: Locator, title: string): Locator {
  return panel.getByTestId('trace-step').filter({ has: panel.page().locator('[data-slot="trace-title"]', { hasText: title }) });
}

async function tickWidth(panel: Locator, title: string): Promise<number> {
  const box = await rowByTitle(panel, title).locator('.rt-tick > i').boundingBox();
  return box?.width ?? 0;
}

test.describe('走纸带 · 运行轨迹面板', () => {
  test('1440 浅色：读数窗、走纸带、耗时刻度、折叠与筛选', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page);
    await expect(panel.getByTestId('trace-step')).toHaveCount(9);
    await page.waitForTimeout(400);

    // ① 标题条
    await expect(panel.locator('.rt-title')).toHaveText('运行轨迹');
    await expect(panel.locator('.rt-count')).toHaveText('9 条');
    await expect(panel.locator('.rt-run')).toContainText('1 步在做');
    await expect(panel.getByRole('button', { name: '刷新' })).toBeVisible();

    // ② 读数窗：真实 L3 口径
    const readout = panel.getByTestId('trace-readout');
    await expect(readout.locator('.rt-gauge-label').first()).toHaveText('缓存命中率');
    await expect(readout.locator('.rt-gauge-value').first()).toHaveText('80%');
    await expect(readout).toContainText('L3 真实命中 12,400 tok · L1 3 · L2 2');
    await expect(readout.locator('.rt-gauge-value').nth(1)).toHaveText('$0.019');
    await expect(readout).toContainText('输入 6,780 · 输出 572');
    await expect(readout.locator('.rt-meter')).toHaveAttribute('data-estimated', 'false');
    await expect(readout.locator('.rt-mix-legend')).toContainText('步骤 9');
    await expect(readout.locator('.rt-mix-legend')).toContainText('LLM 3');
    await expect(readout.locator('.rt-mix-legend')).toContainText('工具 3');
    await expect(readout.locator('.rt-mix-legend')).toContainText('其余 3');
    const mixWidths = await readout.locator('.rt-mix-bar > i').evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width));
    expect(mixWidths).toHaveLength(3);
    expect(Math.abs(mixWidths[0] - mixWidths[1])).toBeLessThan(1.5);
    expect(Math.abs(mixWidths[1] - mixWidths[2])).toBeLessThan(1.5);

    // ④ 走纸带：打孔进纸边（背景是 14px 孔距的圆孔）+ 节点钉在孔列上
    const tapeBackground = await panel.locator('.rt-tape').evaluate((el) => {
      const style = getComputedStyle(el, '::before');
      return `${style.backgroundImage}|${style.backgroundSize}`;
    });
    expect(tapeBackground).toContain('radial-gradient');
    expect(tapeBackground).toContain('6px 14px');

    // ⑤ 步骤行：类型列对齐、节点列对齐、子任务缩进与肘线
    await expect(panel.locator('.rt-type')).toHaveText(['LLM', 'TOOL', 'TOOL', 'LLM', 'TOOL', 'SYS', 'LLM', 'SYS', 'USER']);
    // 顶层步骤的类型字标与标题各自对齐成一列（子任务按 depth 再缩进 14px）
    const typeLeft = await panel
      .locator('[data-testid="trace-step"][data-depth="0"] .rt-type')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
    expect(new Set(typeLeft).size).toBe(1);
    const titleLeft = await panel
      .locator('[data-testid="trace-step"][data-depth="0"] [data-slot="trace-title"]')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
    expect(new Set(titleLeft).size).toBe(1);
    const childTitleLeft = await rowByTitle(panel, '子任务-汇总')
      .locator('[data-slot="trace-title"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().left));
    expect(childTitleLeft - (titleLeft[0] ?? 0)).toBe(14);
    const parentNode = await rowByTitle(panel, '找了个帮手').locator('.rt-node').boundingBox();
    const childNode = await rowByTitle(panel, '子任务-汇总').locator('.rt-node').boundingBox();
    expect(parentNode).not.toBeNull();
    expect(childNode).not.toBeNull();
    expect((childNode?.x ?? 0) - (parentNode?.x ?? 0)).toBeGreaterThan(10);
    await expect(rowByTitle(panel, '子任务-汇总')).toHaveAttribute('data-depth', '1');

    // 耗时刻度：2.3s 的帮手 > 86ms 的改文件（对数刻度会压缩差距，但方向必须对）
    const slowTick = await tickWidth(panel, '找了个帮手');
    const fastTick = await tickWidth(panel, '改一个文件');
    expect(slowTick).toBeGreaterThan(60);
    expect(fastTick).toBeGreaterThan(0);
    expect(slowTick).toBeGreaterThan(fastTick * 1.4);
    // 同屏最长的一步刻度占满，且不比任何一步短
    expect(slowTick).toBeLessThanOrEqual(await tickWidth(panel, '成稿答复'));

    // 错误行：砖红状态 + 砖红附笺
    const errorRow = rowByTitle(panel, '读一个文件');
    await expect(errorRow).toHaveAttribute('data-status', 'error');
    await expect(errorRow.locator('.rt-detail-err')).toHaveText('文件不存在：docs/roadmap.md');

    // 默认展开：成稿答复的附笺可见；点一下折叠、再点展开
    const runningRow = rowByTitle(panel, '成稿答复');
    const runningTrigger = runningRow.getByRole('button').first();
    await expect(runningTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(runningRow).toContainText('↑3100 ↓0');
    await runningTrigger.click();
    await expect(runningTrigger).toHaveAttribute('aria-expanded', 'false');
    await expect(runningRow.locator('[data-slot="trace-collapsible-content"]')).toBeHidden();
    await runningTrigger.click();
    await expect(runningTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(runningRow).toContainText('↑3100 ↓0');

    // 父步骤折叠：整串子任务随之隐藏，节点与刻度仍在
    const helperRow = rowByTitle(panel, '找了个帮手');
    const childRow = rowByTitle(panel, '子任务-汇总');
    await expect(childRow).toBeVisible();
    await helperRow.getByRole('button').first().click();
    await expect(childRow).toBeHidden();
    await helperRow.getByRole('button').first().click();
    await expect(childRow).toBeVisible();

    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-light.png') });
    await panel.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-light-panel.png') });

    // ⑥ 底账折子：点开才挂 RunDiagnostics
    const ledger = panel.locator('.rt-ledger');
    await expect(panel.getByTestId('run-diagnostics')).toHaveCount(0);
    await ledger.locator('summary').first().click();
    await expect(panel.getByTestId('run-diagnostics')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-light-ledger.png') });
    await panel.locator('.rt-ledger-sum').click();
    await expect(panel.getByTestId('run-diagnostics')).toHaveCount(0);

    // ③ 筛选索引行：TOOL → 命中计数 3 / 9、扁平展示；回到全部步骤
    const filterRow = panel.locator('.rt-filter');
    await expect(filterRow).toHaveAttribute('data-filtered', 'false');
    await expect(panel.locator('.rt-filter-count')).toHaveText('9 步');
    await panel.getByRole('combobox', { name: '步骤类型筛选' }).click();
    await expect(page.getByRole('option', { name: '全部步骤' })).toBeVisible();
    await page.getByRole('option', { name: 'TOOL', exact: true }).click();
    await expect(filterRow).toHaveAttribute('data-filtered', 'true');
    await expect(panel.locator('.rt-filter-count')).toHaveText('3 / 9');
    await expect(panel.getByTestId('trace-step')).toHaveCount(3);
    await expect(panel.getByTestId('trace-step').filter({ hasText: '读一个文件' })).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-light-filtered.png') });
    await panel.getByRole('combobox', { name: '步骤类型筛选' }).click();
    await page.getByRole('option', { name: '全部步骤' }).click();
    await expect(panel.locator('.rt-filter-count')).toHaveText('9 步');
    await expect(panel.getByTestId('trace-step')).toHaveCount(9);

    // ⑧ 撕口导出条：滚到底能看到
    const viewport = panel.getByTestId('trace-scroll').locator('[data-slot="scroll-area-viewport"]');
    await viewport.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const tearButton = panel.getByRole('button', { name: '导出 JSONL 审计' });
    await expect(tearButton).toBeVisible();
    await expect(tearButton).toBeEnabled();
    const tearBorder = await panel.locator('.rt-tear').evaluate((el) => getComputedStyle(el).borderTopStyle);
    expect(tearBorder).toBe('dashed');

    // axe：面板子树无 serious / critical
    const violations = await axeSerious(page, panel);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
  });

  test('1440 深色：定妆照与 axe', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page, { theme: 'dark' });
    await expect(panel.getByTestId('trace-step')).toHaveCount(9);
    await page.waitForTimeout(400);
    await expect(panel.getByTestId('trace-readout')).toContainText('L3 真实命中 12,400 tok · L1 3 · L2 2');
    const nodeColor = await rowByTitle(panel, '成稿答复')
      .locator('.rt-node')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    // 运行中节点：实心苔绿（深色令牌 #7fb39d → rgb(127, 179, 157)）
    expect(nodeColor).toBe('rgb(127, 179, 157)');
    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-dark.png') });
    await panel.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-dark-panel.png') });
    const violations = await axeSerious(page, panel);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
  });

  test('估算口径：命中条打斜纹，标注（估算）', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page, {
      stats: {
        trace: { steps: 9, llmCalls: 6, toolCalls: 3, totalCost: 0.004, totalTokensIn: 1200, totalTokensOut: 300, cacheHits: 2 },
        cache: { l1Hits: 1, l2Hits: 0 },
        l1Enabled: true,
      },
    });
    const readout = panel.getByTestId('trace-readout');
    await expect(readout.locator('.rt-gauge-label').first()).toHaveText('缓存命中率（估算）');
    await expect(readout.locator('.rt-gauge-value').first()).toHaveText('25%');
    await expect(readout.locator('.rt-meter')).toHaveAttribute('data-estimated', 'true');
    await expect(readout).toContainText('无 provider 命中反馈 · L1 1 · L2 0');
    // 9 步 = LLM 6 + 工具 3，没有剩余步骤就不出现「其余」
    await expect(readout.locator('.rt-mix-legend')).not.toContainText('其余');
  });

  test('空态：走纸带上的空心节点与原文案', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page, {
      empty: true,
      stats: {
        trace: { steps: 0, llmCalls: 0, toolCalls: 0, totalCost: 0, totalTokensIn: 0, totalTokensOut: 0 },
        cache: {},
        l1Enabled: true,
      },
    });
    await expect(panel.getByTestId('trace-step')).toHaveCount(0);
    const empty = panel.locator('.rt-empty');
    await expect(empty).toBeVisible();
    await expect(empty.locator('.rt-empty-title')).toHaveText('暂无运行记录');
    await expect(empty).toContainText('发送消息后，每一步动作都会实时出现在这里。');
    await expect(panel.locator('.rt-count')).toHaveText('0 条');
    await expect(panel.getByRole('button', { name: '导出 JSONL 审计' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: '导出 JSONL', exact: true })).toBeDisabled();
    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-1440-empty.png') });
    const violations = await axeSerious(page, panel);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
  });

  test('390 窄屏 Sheet：去掉重复标题、无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = await openTrace(page);
    const dialog = page.getByRole('dialog', { name: '运行轨迹' });
    await expect(dialog).toBeVisible();
    // Sheet 已经写了「运行轨迹」，面板自己的标题字要藏起来
    await expect(panel.locator('.rt-title')).toBeHidden();
    await expect(panel.locator('.rt-count')).toBeVisible();
    await expect(panel.getByTestId('trace-step')).toHaveCount(9);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, 'trace-390-sheet.png') });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '运行轨迹面板' })).toBeFocused();
  });

  test('1200 桌面窄栏（w-80）：读数完整、无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    const panel = await openTrace(page);
    const box = await page.locator('aside#chat-trace-panel').boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(319);
    expect(box?.width).toBeLessThanOrEqual(321);
    await expect(panel.getByTestId('trace-readout')).toContainText('L3 真实命中 12,400 tok · L1 3 · L2 2');
    await expect(panel.locator('.rt-mix-legend')).toContainText('其余 3');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const overflow = await panel
      .locator('.rt-panel, .rt-readout, .rt-gauges, .rt-step')
      .evaluateAll((els) => Math.max(...els.map((el) => el.scrollWidth - el.clientWidth)));
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('减少动效：运行中节点不再呼吸', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page);
    const animation = await rowByTitle(panel, '成稿答复')
      .locator('.rt-node')
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(animation).toBe('none');
  });

  test('动效：恢复历史轨迹不逐条入场', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openTrace(page);
    await expect(panel.locator('[data-motion="trace-step-enter"]')).toHaveCount(9);
    await expect(panel.locator('[data-motion="trace-step-enter"][data-motion-fresh="true"]')).toHaveCount(0);
  });
});
