import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { StatsInfo } from '../src/types';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const richStats: StatsInfo = {
  overview: {
    sessions: 6,
    messages: 184,
    tokensIn: 128400,
    tokensOut: 38100,
    cost: 1.284,
    truncations: 3,
    cacheHitSteps: 7,
  },
  process: {
    steps: 42,
    llmCalls: 18,
    toolCalls: 24,
    tokensIn: 98900,
    tokensOut: 31200,
    cost: 0.842,
  },
  context: {
    maxTokens: 120000,
    quality: {
      injections: 12,
      compactions: 5,
      truncations: 3,
      modelRoutes: 9,
      reasoningHints: 2,
      toolDefinitions: 26,
      toolDefBytes: 18432,
    },
    perSession: [
      {
        id: 'long',
        title: '长会话：重建缓存与上下文预算',
        mode: 'plan',
        messages: 64,
        tokensIn: 92000,
        tokensOut: 22000,
        cost: 0.42,
        estimatedTokens: 114000,
        contextBudget: 120000,
        contextUsage: 95,
        truncated: true,
        truncations: 2,
      },
      {
        id: 'review',
        title: '代码审查',
        mode: 'normal',
        messages: 28,
        tokensIn: 42000,
        tokensOut: 9000,
        cost: 0.18,
        estimatedTokens: 49500,
        contextBudget: 60000,
        contextUsage: 82.5,
        truncated: false,
        truncations: 0,
      },
      {
        id: 'digest',
        title: '资料归纳',
        mode: 'chat',
        messages: 18,
        tokensIn: 22000,
        tokensOut: 6000,
        cost: 0.09,
        estimatedTokens: 38500,
        contextBudget: 60000,
        contextUsage: 64.2,
        truncated: false,
        truncations: 0,
      },
      {
        id: 'api',
        title: '接口调试',
        mode: 'normal',
        messages: 12,
        tokensIn: 18000,
        tokensOut: 5000,
        cost: 0.07,
        estimatedTokens: 28860,
        contextBudget: 60000,
        contextUsage: 48.1,
        truncated: false,
        truncations: 0,
      },
      {
        id: 'prd',
        title: '需求拆解',
        mode: 'plan',
        messages: 9,
        tokensIn: 12000,
        tokensOut: 4000,
        cost: 0.05,
        estimatedTokens: 20040,
        contextBudget: 60000,
        contextUsage: 33.4,
        truncated: false,
        truncations: 0,
      },
      {
        id: 'notes',
        title: '会议纪要',
        mode: 'normal',
        messages: 4,
        tokensIn: 4000,
        tokensOut: 1000,
        cost: 0.02,
        estimatedTokens: 7680,
        contextBudget: 60000,
        contextUsage: 12.8,
        truncated: false,
        truncations: 0,
      },
      {
        id: 'quick',
        title: '临时问答',
        mode: 'chat',
        messages: 2,
        tokensIn: 1000,
        tokensOut: 300,
        cost: 0.01,
        estimatedTokens: 2520,
        contextBudget: 60000,
        contextUsage: 4.2,
        truncated: false,
        truncations: 0,
      },
    ],
  },
  taskProfile: [
    { type: '代码修改', count: 9, avgTurns: 6, avgCost: 0.18, failRate: 12 },
    { type: '资料调研', count: 7, avgTurns: 8, avgCost: 0.24, failRate: 0 },
    { type: '日常问答', count: 6, avgTurns: 2, avgCost: 0.03, failRate: 0 },
    { type: '文档整理', count: 5, avgTurns: 4, avgCost: 0.07, failRate: 0 },
    { type: '数据分析', count: 4, avgTurns: 7, avgCost: 0.21, failRate: 25 },
    { type: '接口调试', count: 3, avgTurns: 9, avgCost: 0.31, failRate: 33 },
    { type: '自动化编排', count: 2, avgTurns: 12, avgCost: 0.42, failRate: 50 },
    { type: '视觉检查', count: 2, avgTurns: 5, avgCost: 0.09, failRate: 0 },
    { type: '数据核对', count: 1, avgTurns: 3, avgCost: 0.02, failRate: 0 },
  ],
  cache: {
    l1Enabled: true,
    l1Threshold: 0.62,
    l2TtlMin: 45,
    l1: { hits: 12, misses: 20, rate: 37.5 },
    l2: { hits: 4, misses: 6, rate: 40 },
    l3: {
      hits: 5,
      tokens: 4200,
      realHits: 3,
      realTokens: 12000,
      realMissTokens: 24000,
      realRate: 33.3,
      insights: {
        feedback: {
          status: 'ok',
          coverage: 82.5,
          reportedRequests: 33,
          absentRequests: 7,
          message: '缓存反馈覆盖率 82.5%，账本口径可信。',
        },
        rateDrop: {
          dropped: true,
          recentRate: 12,
          previousRate: 64,
          delta: 52,
          changeReason: 'prefix-change',
          causeLabel: '系统提示、工具定义或上下文锚点变化，前缀指纹已变',
          summary: '近期真实命中率从 64% 降至 12%（-52 个百分点）：系统提示、工具定义或上下文锚点变化，前缀指纹已变',
          recentSamples: 5,
          previousSamples: 5,
        },
      },
      byRun: [
        {
          runId: 'run-20261219-a1',
          sessionId: 's-1',
          objective: '缓存缺陷收口验收',
          providerId: 'deepseek',
          model: 'deepseek-chat',
          status: 'completed',
          createdAt: 1766100000000,
          tokensCached: 12000,
          tokensCacheMiss: 3000,
          cacheWriteTokens: 2000,
          cacheFeedback: { reported: 4, absent: 1 },
          cacheGrossSaved: 0.12,
          cacheNetSaved: 0.09,
          cacheWritePremium: 0.03,
        },
        {
          runId: 'run-20261219-b2',
          sessionId: 's-2',
          objective: '高写入低价测试',
          providerId: 'openai',
          model: 'gpt-5.2',
          status: 'failed',
          createdAt: 1766090000000,
          tokensCached: 1000,
          tokensCacheMiss: 9000,
          cacheWriteTokens: 5000,
          cacheFeedback: { reported: 0, absent: 2 },
          cacheGrossSaved: 0.01,
          cacheNetSaved: -0.004,
          cacheWritePremium: 0.014,
        },
      ],
    },
    savedCost: 0.128,
    overall: { served: 16, total: 32, rate: 50 },
  },
  ecosystem: {
    tenant: {
      id: 't-lab',
      sessions: 6,
      storageBytes: 7_340_032,
      maxStorageBytes: 52_428_800,
    },
    plugins: { total: 5, started: 4, error: 1, watched: 3 },
    diagnostics: [
      {
        id: 'duplicate-tool',
        kind: 'conflict',
        message: '工具名 read_file 被重复注册',
      },
    ],
    mcp: [
      { name: 'filesystem', type: 'stdio', state: 'connected', tools: 6, health: { state: 'ok', failures: 0 } },
      {
        name: 'browser',
        type: 'http',
        state: 'auth-required',
        tools: 3,
        auth: { state: 'needs-login' },
        health: { state: 'degraded', failures: 2 },
      },
      { name: 'search', type: 'http', state: 'disconnected', tools: 0, health: { state: 'down', failures: 5 } },
    ],
  },
};

const emptyStats: StatsInfo = {
  overview: { sessions: 0, messages: 0, tokensIn: 0, tokensOut: 0, cost: 0, truncations: 0, cacheHitSteps: 0 },
  process: { steps: 0, llmCalls: 0, toolCalls: 0, tokensIn: 0, tokensOut: 0, cost: 0 },
  context: {
    maxTokens: 60000,
    quality: {
      injections: 0,
      compactions: 0,
      truncations: 0,
      modelRoutes: 0,
      reasoningHints: 0,
      toolDefinitions: 0,
      toolDefBytes: 0,
    },
    perSession: [],
  },
  taskProfile: [],
  cache: {
    l1Enabled: true,
    l1Threshold: 0.58,
    l2TtlMin: 30,
    l1: { hits: 0, misses: 0, rate: 0 },
    l2: { hits: 0, misses: 0, rate: 0 },
    l3: { hits: 0, tokens: 0, realHits: 0, realTokens: 0, realMissTokens: 0, realRate: 0 },
    savedCost: 0,
    overall: { served: 0, total: 0, rate: 0 },
  },
  ecosystem: {
    tenant: { id: 't-empty', sessions: 0, storageBytes: 0, maxStorageBytes: 0 },
    plugins: { total: 0, started: 0, error: 0, watched: 0 },
    diagnostics: [],
    mcp: null,
  },
};

interface FixtureOptions {
  stats?: StatsInfo;
  statsAfterClear?: StatsInfo;
  statsMode?: 'ok' | 'fail-first' | 'fail';
  clearDelayMs?: number;
}

async function setupStatsPage(page: Page, options: FixtureOptions = {}) {
  const fixture = {
    stats: structuredClone(options.stats ?? richStats),
    statsAfterClear: options.statsAfterClear ? structuredClone(options.statsAfterClear) : null,
    statsMode: options.statsMode ?? 'ok',
    clearDelayMs: options.clearDelayMs ?? 0,
    statsCalls: 0,
    clears: [] as Record<string, unknown>[],
    configPatches: [] as Record<string, unknown>[],
    config: {
      revision: 'config-1',
      context: { maxTokens: 60000 },
      cache: {
        l1Threshold: 0.58,
        l2TtlMin: 30,
        l3: { policy: 'auto', longTtl: false, retention: false, gpt56Explicit: false, explicitResources: false },
      },
      agent: { fallbackProviders: [], maxTurns: 30 },
      provider: {},
      taskTypes: ['默认'],
      routingTargets: [],
    } as {
      revision: string;
      context: { maxTokens: number };
      cache: Record<string, unknown>;
      agent: { fallbackProviders: string[]; maxTurns: number };
      provider: Record<string, unknown>;
      taskTypes: string[];
      routingTargets: unknown[];
    },
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = method === 'GET' ? {} : ((request.postDataJSON() ?? {}) as Record<string, unknown>);
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/stats') {
      fixture.statsCalls += 1;
      if (fixture.statsMode === 'fail' || (fixture.statsMode === 'fail-first' && fixture.statsCalls === 1)) {
        return route.fulfill({ status: 500, json: { error: '统计服务暂时不可用' } });
      }
      return route.fulfill({ json: fixture.stats });
    }
    if (path === '/api/cache/clear' && method === 'POST') {
      fixture.clears.push(body);
      if (fixture.clearDelayMs) await new Promise((resolve) => setTimeout(resolve, fixture.clearDelayMs));
      if (fixture.statsAfterClear) fixture.stats = fixture.statsAfterClear;
      return route.fulfill({ json: { ok: true, tenantId: 't-lab', scope: body.scope ?? 'all', removed: { l1: 12, l2: 4 } } });
    }
    if (path === '/api/sessions' || path === '/api/workspaces' || path === '/api/v2/runs') return route.fulfill({ json: [] });
    if (path === '/api/models' || path === '/api/providers') return route.fulfill({ json: [] });
    if (path === '/api/nav') return route.fulfill({ json: { items: [] } });
    if (path === '/api/commands/list') return route.fulfill({ json: { commands: [] } });
    if (path === '/api/items') return route.fulfill({ json: { items: [], projects: [] } });
    if (path === '/api/automations') return route.fulfill({ json: { automations: [], occurrences: [] } });
    if (path === '/api/plugins') return route.fulfill({ json: [] });
    if (path === '/api/plugins/diagnostics') return route.fulfill({ json: [] });
    if (path === '/api/config') {
      if (method === 'PATCH') {
        const patch = body as { cache?: Record<string, unknown> };
        fixture.configPatches.push(body);
        fixture.config = {
          ...fixture.config,
          ...body,
          cache: { ...fixture.config.cache, ...(patch.cache ?? {}) },
        };
        return route.fulfill({ json: { ok: true, revision: 'config-2' } });
      }
      return route.fulfill({ json: fixture.config });
    }
    if (path === '/api/cache/hints') {
      return route.fulfill({ json: method === 'GET' ? { hints: [] } : { ok: true, hints: [] } });
    }
    return route.fulfill({ json: {} });
  });
  return fixture;
}

async function openStats(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await page.goto('/?view=stats');
  await expect(page.getByRole('heading', { level: 1, name: '缓存与成本' })).toBeVisible();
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
}

async function checkNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    scroll: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.stats-hub [data-slot="scroll-area-viewport"]')).map(
        (viewport) => viewport.scrollWidth - viewport.clientWidth,
      ),
    ),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.scroll).toBeLessThanOrEqual(1);
}

async function scrollStats(page: Page, position: 'top' | 'bottom') {
  const viewport = page.locator('.stats-hub [data-slot="scroll-area-viewport"]').first();
  await viewport.evaluate((element, target) => {
    element.scrollTo({ top: target === 'bottom' ? element.scrollHeight : 0 });
  }, position);
}

test('算力账房桌面：总账、回水三格、省回凭条、支出账、画像、上下文与生态底账', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupStatsPage(page);
  await openStats(page);

  await expect(page.locator('.stats-eyebrow')).toHaveText('观测 · 算力账房');
  await expect(page.getByText('三层缓存、调用消耗与上下文质量。')).toBeVisible();
  await expect(page.locator('.stats-update')).toHaveText('每 5 秒更新');
  await expect(page.getByRole('button', { name: '清理本租户缓存' })).toBeVisible();
  await expect(page.locator('.stats-clear-note')).toHaveText('仅清 L1 / L2');

  const cells = page.locator('.stats-ledger-cell');
  await expect(cells).toHaveCount(5);
  await expect(cells.nth(0)).toContainText('会话');
  await expect(cells.nth(0)).toContainText('6');
  await expect(cells.nth(0)).toContainText('历史累计');
  await expect(cells.nth(1)).toContainText('184');
  await expect(cells.nth(2)).toContainText('166,500');
  await expect(cells.nth(2)).toContainText('输入 128,400 · 输出 38,100');
  await expect(cells.nth(2).locator('.stats-token-bar')).toBeVisible();
  await expect(cells.nth(3)).toContainText('$1.28');
  await expect(cells.nth(3)).toContainText('已含缓存折扣');
  await expect(cells.nth(4)).toContainText('3');
  await expect(cells.nth(4)).toHaveAttribute('data-warn', 'true');
  const ledgerFoot = page.locator('.stats-ledger-foot');
  await expect(ledgerFoot).toContainText('缓存跳过 7 步');
  await expect(ledgerFoot).toContainText('折合省回 $0.128');

  const recovery = page.locator('.stats-recovery');
  await expect(recovery.getByRole('heading', { level: 2, name: '三层缓存' })).toBeVisible();
  await expect(recovery).toContainText('命中率越高，重复计算与模型调用越少。');
  const receipt = recovery.locator('.stats-receipt');
  await expect(receipt).toContainText('省回凭条');
  await expect(receipt).toContainText('累计避免的调用');
  await expect(receipt).toContainText('模型 12 · 工具 4');
  await expect(receipt).toContainText('折合节省');
  await expect(receipt).toContainText('$0.128');

  const layers = recovery.locator('.stats-layer');
  await expect(layers).toHaveCount(3);
  await expect(layers.nth(0)).toContainText('L1');
  await expect(layers.nth(0)).toContainText('语义问答');
  await expect(layers.nth(0)).toContainText('37.5%');
  await expect(layers.nth(0)).toContainText('命中 12 次');
  await expect(layers.nth(0)).toContainText('阈值 ≥ 0.62 · 已启用');
  await expect(layers.nth(0).locator('.stats-gauge')).toHaveAttribute('aria-label', 'L1 语义缓存命中率 37.5%');
  await expect(layers.nth(1)).toContainText('40.0%');
  await expect(layers.nth(1)).toContainText('命中 4 次');
  await expect(layers.nth(1)).toContainText('有效期 45 分钟 · 重复调用不重算');
  await expect(layers.nth(2)).toContainText('prompt 前缀');
  await expect(layers.nth(2)).toContainText('33.3%');
  await expect(layers.nth(2)).toContainText('命中 3 次');
  await expect(layers.nth(2)).toContainText('真实命中 12,000 tokens');
  await expect(layers.nth(2).locator('.stats-layer-status')).toHaveText('真实反馈');
  const fillHeights = await layers
    .locator('.stats-gauge-fill')
    .evaluateAll((elements) => elements.map((element) => (element as HTMLElement).style.height));
  expect(fillHeights).toEqual(['37.5%', '40%', '33.3%']);
  const insights = recovery.locator('.stats-insights');
  await expect(insights.locator('.stats-insight-card')).toHaveCount(2);
  await expect(insights).toContainText('缓存反馈覆盖率 82.5%');
  await expect(insights).toContainText('-52pt');
  await expect(insights).toContainText('前缀指纹已变');
  const runLedger = recovery.locator('.stats-run-ledger');
  await expect(runLedger).toContainText('按运行下钻');
  await expect(runLedger.locator('tbody tr')).toHaveCount(2);
  await expect(runLedger.locator('tbody tr').nth(0)).toContainText('缓存缺陷收口验收');
  await expect(runLedger.locator('tbody tr').nth(0)).toContainText('4 / 1');
  await expect(runLedger.locator('tbody tr').nth(0)).toContainText('$0.090');
  await expect(runLedger.locator('tbody tr').nth(1)).toContainText('-$0.0040');

  const process = page.locator('.stats-process');
  await expect(process.getByRole('heading', { level: 2, name: '进程统计' })).toBeVisible();
  await expect(process).toContainText('进程内累计');
  await expect(process.locator('.stats-process-cost')).toHaveText('$0.842');
  await expect(process).toContainText('进程内累计，已含缓存折扣');
  const tokens = process.locator('.stats-process-tokens');
  await expect(tokens).toContainText('输入 98,900');
  await expect(tokens).toContainText('输出 31,200');
  const processRows = process.locator('.stats-process-row');
  await expect(processRows).toHaveCount(3);
  await expect(processRows.nth(0)).toContainText('执行步骤');
  await expect(processRows.nth(0)).toContainText('42');
  await expect(processRows.nth(0)).toContainText('LLM 调用、工具调用与缓存命中');
  await expect(processRows.nth(1)).toContainText('LLM 调用');
  await expect(processRows.nth(1)).toContainText('18');
  await expect(processRows.nth(1)).toContainText('实际请求模型次数');
  await expect(processRows.nth(2)).toContainText('工具调用');
  await expect(processRows.nth(2)).toContainText('24');
  await expect(processRows.nth(2)).toContainText('Agent 执行工具次数');

  const profile = page.locator('.stats-profile');
  await expect(profile.getByRole('heading', { level: 2, name: '任务画像' })).toBeVisible();
  await expect(profile).toContainText('按任务类型汇总轮数、成本与失败率');
  const profileRows = profile.locator('.stats-profile-row');
  await expect(profileRows).toHaveCount(8);
  await expect(profileRows.nth(0)).toContainText('代码修改');
  await expect(profileRows.nth(0)).toContainText('9 次');
  await expect(profileRows.nth(0)).toContainText('平均 6 轮');
  await expect(profileRows.nth(0)).toContainText('均价 $0.180');
  await expect(profileRows.nth(0)).toContainText('失败 12%');
  await expect(profileRows.nth(0)).toHaveAttribute('data-warn', 'true');
  await expect(profileRows.nth(1)).toHaveAttribute('data-warn', 'false');
  const profileExpand = profile.getByRole('button', { name: '展开其余 1 类' });
  await profileExpand.click();
  await expect(profileRows).toHaveCount(9);
  await expect(profileRows.nth(8)).toContainText('数据核对');
  await expect(profile.getByRole('button', { name: '收起其余分类' })).toHaveAttribute('aria-expanded', 'true');
  await profile.getByRole('button', { name: '收起其余分类' }).click();
  await expect(profileRows).toHaveCount(8);

  const sessions = page.locator('.stats-context-sessions');
  await expect(sessions.getByRole('heading', { level: 2, name: '会话上下文余量' })).toBeVisible();
  const sessionRows = sessions.locator('.stats-context-row');
  await expect(sessionRows).toHaveCount(5);
  await expect(sessionRows.nth(0)).toContainText('长会话：重建缓存与上下文预算');
  await expect(sessionRows.nth(0)).toContainText('plan');
  await expect(sessionRows.nth(0)).toContainText('$0.420');
  await expect(sessionRows.nth(0)).toContainText('估算占用 95.0%');
  await expect(sessionRows.nth(0)).toContainText('估算 114,000 / 预算 120,000');
  await expect(sessionRows.nth(0)).toContainText('截断 2 次');
  await expect(sessionRows.nth(0)).toHaveAttribute('data-tone', 'danger');
  await expect(sessionRows.nth(1)).toContainText('代码审查');
  await expect(sessionRows.nth(1)).toHaveAttribute('data-tone', 'warn');
  await expect(sessionRows.nth(2)).toContainText('资料归纳');
  await expect(sessionRows.nth(2)).toHaveAttribute('data-tone', 'ok');
  await expect(sessions.locator('.stats-context-row').filter({ hasText: '临时问答' })).toHaveCount(0);
  await sessions.getByRole('button', { name: '展开其余 2 条' }).click();
  await expect(sessionRows).toHaveCount(7);
  await expect(sessionRows.last()).toContainText('临时问答');
  await sessions.getByRole('button', { name: '收起其余会话' }).click();
  await expect(sessionRows).toHaveCount(5);

  const quality = page.locator('.stats-context-quality');
  await expect(quality.getByRole('heading', { level: 2, name: '上下文质量' })).toBeVisible();
  const qualityCells = quality.locator('.stats-quality-cell');
  await expect(qualityCells).toHaveCount(6);
  await expect(qualityCells.nth(0)).toContainText('01');
  await expect(qualityCells.nth(0)).toContainText('上下文注入');
  await expect(qualityCells.nth(0)).toContainText('12');
  await expect(qualityCells.nth(0)).toContainText('按需注入次数');
  await expect(qualityCells.nth(2)).toHaveAttribute('data-warn', 'true');
  await expect(qualityCells.nth(2)).toContainText('03');
  await expect(qualityCells.nth(2)).toContainText('截断');
  await expect(qualityCells.nth(2)).toContainText('超预算时丢弃早期消息');
  await expect(qualityCells.nth(5)).toContainText('06');
  await expect(qualityCells.nth(5)).toContainText('工具面');
  await expect(qualityCells.nth(5)).toContainText('26');
  await expect(qualityCells.nth(5)).toContainText('描述与参数约 18,432 B');

  const ecosystem = page.locator('.stats-ecosystem');
  await expect(ecosystem.getByRole('heading', { level: 2, name: '生态健康' })).toBeVisible();
  const ecoReadouts = ecosystem.locator('.stats-eco-readouts');
  await expect(ecoReadouts).toContainText('插件 4/5 运行');
  await expect(ecoReadouts).toContainText('错误 1');
  await expect(ecoReadouts).toContainText('热重载 3');
  await expect(ecoReadouts).toContainText('租户 t-lab · 会话 6');
  await expect(ecosystem.locator('.stats-storage')).toContainText('存储 7.0 MB / 50.0 MB');
  await expect(ecosystem.locator('.stats-storage-track')).toHaveAttribute('aria-label', '租户存储占用 14.0%');
  const mcpRows = ecosystem.locator('.stats-mcp-table tbody tr');
  await expect(mcpRows).toHaveCount(3);
  await expect(mcpRows.nth(0)).toContainText('filesystem');
  await expect(mcpRows.nth(0)).toContainText('connected');
  await expect(mcpRows.nth(0)).toContainText('ok');
  await expect(mcpRows.nth(1)).toContainText('auth-required · needs-login');
  await expect(mcpRows.nth(1)).toContainText('degraded · 2');
  await expect(mcpRows.nth(2)).toContainText('disconnected');
  await expect(mcpRows.nth(2)).toContainText('down · 5');
  const diagnostics = ecosystem.locator('.stats-diagnostics');
  await expect(diagnostics).toContainText('插件诊断');
  await expect(diagnostics).toContainText('工具名 read_file 被重复注册');

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await scrollStats(page, 'top');
  await page.screenshot({ path: testInfo.outputPath('stats-1440-light.png') });
  await scrollStats(page, 'bottom');
  await expect(ecosystem).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('stats-1440-light-lower.png') });
  await scrollStats(page, 'top');

  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(320);
  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-1440-dark.png') });
  await scrollStats(page, 'bottom');
  await page.screenshot({ path: testInfo.outputPath('stats-1440-dark-lower.png') });
});

test('缓存与成本页统一管理缓存策略，默认折叠', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await setupStatsPage(page);
  await openStats(page);
  const panel = page.getByTestId('cache-policy-panel');
  await expect(panel.getByRole('heading', { level: 2, name: '缓存策略' })).toBeVisible();
  const details = panel.getByTestId('cache-policy-details');
  const summary = details.locator('summary').first();
  await expect(details).not.toHaveAttribute('open', '');
  await expect(summary).toContainText('当前：L2 30 分钟 · L3 自动');
  await expect(panel.getByLabel('L2 · 工具结果 TTL', { exact: true })).not.toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: testInfo.outputPath('cache-policy-collapsed-1440.png') });

  await summary.click();
  const ttl = panel.getByLabel('L2 · 工具结果 TTL', { exact: true });
  await expect(ttl).toBeEnabled();
  await expect(ttl).toHaveValue('30');
  await ttl.fill('45');
  await ttl.press('Tab');
  await expect.poll(() => (fixture.configPatches.at(-1)?.cache as { l2TtlMin?: number } | undefined)?.l2TtlMin).toBe(45);
  await expect(summary).toContainText('L2 45 分钟');

  const policy = panel.getByLabel('L3 缓存策略', { exact: true });
  await policy.selectOption('economy');
  await expect.poll(() => (fixture.configPatches.at(-1)?.cache as { l3?: { policy?: string } } | undefined)?.l3?.policy).toBe('economy');
  await expect(summary).toContainText('L3 经济');
  await panel.getByText(/自动降级记忆/).click();
  await expect(panel.getByText('暂无被记住的降级路由')).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath('cache-policy-expanded-1440.png') });
  await checkNoOverflow(page);
  await checkAccessibility(page);
});

test('L1 关闭与 L3 无真实反馈时显示空槽而非假柱', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stats = structuredClone(richStats);
  stats.cache.l1Enabled = false;
  stats.cache.l1 = { hits: 0, misses: 5, rate: 0 };
  stats.cache.l3 = { hits: 0, tokens: 300, realHits: 0, realTokens: 0, realMissTokens: 0, realRate: 0 };
  await setupStatsPage(page, { stats });
  await openStats(page);

  const layers = page.locator('.stats-layer');
  await expect(layers.nth(0).locator('.stats-gauge-tube')).toHaveAttribute('data-kind', 'disabled');
  await expect(layers.nth(0).locator('.stats-gauge-empty')).toBeVisible();
  await expect(layers.nth(0).locator('.stats-layer-rate')).toHaveText('已关闭');
  await expect(layers.nth(0).locator('.stats-gauge-fill')).toHaveCount(0);
  await expect(layers.nth(0)).toContainText('阈值 ≥ 0.62 · 已关闭');
  await expect(layers.nth(0).locator('.stats-layer-status')).toHaveText('已关闭');
  await expect(layers.nth(2).locator('.stats-gauge-empty')).toHaveText('—');
  await expect(layers.nth(2).locator('.stats-layer-rate')).toHaveText('—');
  await expect(layers.nth(2).locator('.stats-gauge-fill')).toHaveCount(0);
  await expect(layers.nth(2)).toContainText('暂无真实反馈 · 本地估算 300 tokens');
  await expect(layers.nth(2).locator('.stats-layer-status')).toHaveText('本地估算');
  await expect(page.locator('.stats-gauge-fill')).toHaveCount(1);
  await expect(page.locator('.stats-recovery')).not.toContainText('合计');

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-layers-empty-1440.png') });
});

test('清理缓存确认：再想想不发请求，清理缓存提交 scope 并刷新读数', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const after = structuredClone(richStats);
  after.overview.sessions = 7;
  after.overview.cacheHitSteps = 0;
  after.cache.savedCost = 0;
  const fixture = await setupStatsPage(page, { statsAfterClear: after, clearDelayMs: 1500 });
  await openStats(page);

  await expect(page.locator('.stats-ledger-cell').nth(0)).toContainText('6');
  await page.getByRole('button', { name: '清理本租户缓存' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('清理本租户缓存？', { exact: true })).toBeVisible();
  await expect(dialog).toContainText('清理当前租户的 L1/L2 缓存？正在运行的任务可能重复计算一次。');
  await expect(dialog).toContainText('只影响当前租户的 L1 / L2 缓存；不会删除会话、运行记录与已保存配置。');
  await expect(dialog.getByRole('button', { name: '再想想' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '清理缓存' })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-clear-dialog-1440.png') });

  await dialog.getByRole('button', { name: '再想想' }).click();
  await expect(dialog).toHaveCount(0);
  expect(fixture.clears).toHaveLength(0);

  await page.getByRole('button', { name: '清理本租户缓存' }).click();
  const confirmDialog = page.getByRole('alertdialog');
  await confirmDialog.getByRole('button', { name: '清理缓存' }).click();
  await expect(page.getByRole('button', { name: '清理中…' })).toBeVisible({ timeout: 2000 });
  await expect(page.getByText('已清理 L1 12 条、L2 4 条')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('.stats-ledger-cell').nth(0)).toContainText('7');
  await expect(page.locator('.stats-ledger-foot')).toContainText('缓存跳过 0 步');
  expect(fixture.clears).toEqual([{ scope: 'all' }]);
});

test('统计加载失败可重试，轮询失败保留旧读数并显示细状态栏', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await setupStatsPage(page, { statsMode: 'fail-first' });
  await openStats(page);

  await expect(page.locator('.stats-error-card')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '统计加载失败' })).toBeVisible();
  await expect(page.locator('.stats-error-card')).toContainText('统计服务暂时不可用');
  await expect(page.locator('.stats-ledger')).toHaveCount(0);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-error-1440.png') });

  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.locator('.stats-ledger')).toBeVisible();
  await expect(page.locator('.stats-error-card')).toHaveCount(0);

  fixture.statsMode = 'fail';
  const stale = page.locator('.stats-stale');
  await expect(stale).toBeVisible({ timeout: 8000 });
  await expect(stale).toContainText('统计加载失败 · 正在显示上次读数');
  await expect(stale).toContainText('统计服务暂时不可用');
  await expect(page.locator('.stats-ledger')).toContainText('166,500');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-stale-1440.png') });

  fixture.statsMode = 'ok';
  await stale.getByRole('button', { name: '立即重试' }).click();
  await expect(stale).toHaveCount(0);
  await expect(page.locator('.stats-ledger')).toContainText('166,500');
});

test('空数据时显示真实零值与明确空态，不伪造读数', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupStatsPage(page, { stats: emptyStats });
  await openStats(page);

  const cells = page.locator('.stats-ledger-cell');
  await expect(cells.nth(0)).toContainText('0');
  await expect(cells.nth(2)).toContainText('0');
  await expect(cells.nth(3)).toContainText('$0');
  await expect(cells.nth(4)).toHaveAttribute('data-warn', 'false');
  await expect(page.locator('.stats-ledger-foot')).toContainText('缓存跳过 0 步');
  await expect(page.locator('.stats-ledger-foot')).toContainText('折合省回 $0');

  const layers = page.locator('.stats-layer');
  await expect(layers.nth(0).locator('.stats-layer-rate')).toHaveText('0.0%');
  await expect(layers.nth(1).locator('.stats-layer-rate')).toHaveText('0.0%');
  await expect(layers.nth(2).locator('.stats-gauge-empty')).toHaveText('—');
  await expect(layers.nth(2)).toContainText('暂无真实反馈 · 本地估算 0 tokens');
  await expect(page.locator('.stats-gauge-fill')).toHaveCount(2);
  const heights = await page
    .locator('.stats-gauge-fill')
    .evaluateAll((elements) => elements.map((element) => (element as HTMLElement).style.height));
  expect(heights).toEqual(['0%', '0%']);
  await expect(page.locator('.stats-receipt')).toContainText('模型 0 · 工具 0');

  await expect(page.locator('.stats-process-cost')).toHaveText('$0');
  await expect(page.locator('.stats-profile')).toContainText('暂无任务画像');
  await expect(page.locator('.stats-profile')).toContainText('任务完成后会在这里累积类型、轮数与成本。');
  await expect(page.locator('.stats-profile-row')).toHaveCount(0);
  await expect(page.locator('.stats-context-sessions')).toContainText('暂无会话上下文记录');
  await expect(page.locator('.stats-context-row')).toHaveCount(0);
  await expect(page.locator('.stats-quality-cell')).toHaveCount(6);
  await expect(page.locator('.stats-quality-cell').nth(2)).toHaveAttribute('data-warn', 'false');
  await expect(page.locator('.stats-storage')).toHaveCount(0);
  await expect(page.locator('.stats-mcp-table')).toHaveCount(0);
  await expect(page.locator('.stats-diagnostics')).toHaveCount(0);

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-empty-1440.png') });
  await scrollStats(page, 'bottom');
  await page.screenshot({ path: testInfo.outputPath('stats-empty-1440-lower.png') });
});

test('768px 单栏阅读顺序与无横向溢出', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await setupStatsPage(page);
  await openStats(page);

  const recoveryBox = await page.locator('.stats-recovery').boundingBox();
  const processBox = await page.locator('.stats-process').boundingBox();
  expect(recoveryBox && processBox).toBeTruthy();
  if (recoveryBox && processBox) {
    expect(Math.abs(processBox.x - recoveryBox.x)).toBeLessThan(2);
    expect(processBox.y).toBeGreaterThan(recoveryBox.y + recoveryBox.height - 2);
  }
  const sessionsBox = await page.locator('.stats-context-sessions').boundingBox();
  const qualityBox = await page.locator('.stats-context-quality').boundingBox();
  expect(sessionsBox && qualityBox).toBeTruthy();
  if (sessionsBox && qualityBox) {
    expect(Math.abs(qualityBox.x - sessionsBox.x)).toBeLessThan(2);
    expect(qualityBox.y).toBeGreaterThan(sessionsBox.y + sessionsBox.height - 2);
  }
  const cells = page.locator('.stats-ledger-cell');
  const firstCell = await cells.nth(0).boundingBox();
  const secondCell = await cells.nth(1).boundingBox();
  const tokensCell = await cells.nth(2).boundingBox();
  expect(firstCell && secondCell && tokensCell).toBeTruthy();
  if (firstCell && secondCell && tokensCell) {
    expect(Math.abs(firstCell.y - secondCell.y)).toBeLessThan(3);
    expect(tokensCell.y).toBeGreaterThan(firstCell.y + firstCell.height - 2);
    expect(tokensCell.width).toBeGreaterThan(firstCell.width * 1.6);
  }
  const layers = page.locator('.stats-layer');
  await expect(layers).toHaveCount(3);
  const firstLayer = await layers.nth(0).boundingBox();
  const secondLayer = await layers.nth(1).boundingBox();
  if (firstLayer && secondLayer) {
    expect(Math.abs(secondLayer.x - firstLayer.x)).toBeLessThan(2);
    expect(secondLayer.y).toBeGreaterThan(firstLayer.y + firstLayer.height - 2);
  }
  const mcpScroll = page.locator('.stats-mcp-scroll');
  const mcpFits = await mcpScroll.evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
  expect(mcpFits).toBe(true);

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-768.png') });
  await scrollStats(page, 'bottom');
  await page.screenshot({ path: testInfo.outputPath('stats-768-lower.png') });
});

test('390px 移动端账页重排、内部表格滚动与无横向溢出', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupStatsPage(page);
  await openStats(page);

  const cells = page.locator('.stats-ledger-cell');
  const firstCell = await cells.nth(0).boundingBox();
  const secondCell = await cells.nth(1).boundingBox();
  const tokensCell = await cells.nth(2).boundingBox();
  expect(firstCell && secondCell && tokensCell).toBeTruthy();
  if (firstCell && secondCell && tokensCell) {
    expect(Math.abs(firstCell.y - secondCell.y)).toBeLessThan(3);
    expect(secondCell.x).toBeGreaterThan(firstCell.x + 10);
    expect(tokensCell.width).toBeGreaterThan(firstCell.width * 1.6);
  }
  const layers = page.locator('.stats-layer');
  const firstLayer = await layers.nth(0).boundingBox();
  const secondLayer = await layers.nth(1).boundingBox();
  if (firstLayer && secondLayer) {
    expect(Math.abs(firstLayer.x - secondLayer.x)).toBeLessThan(2);
    expect(secondLayer.y).toBeGreaterThan(firstLayer.y + firstLayer.height - 2);
  }
  const layerDisplay = await layers.nth(0).evaluate((element) => getComputedStyle(element).display);
  expect(layerDisplay).toBe('grid');
  await expect(page.locator('.stats-context-mode').first()).toBeHidden();
  await expect(page.locator('.stats-quality-board')).toBeVisible();
  const mcpScroll = page.locator('.stats-mcp-scroll');
  const scrollable = await mcpScroll.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(scrollable).toBe(true);

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('stats-390.png') });
  await scrollStats(page, 'bottom');
  await expect(page.locator('.stats-ecosystem')).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('stats-390-lower.png') });
});
