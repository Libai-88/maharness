import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { LockSkill, LockValidation, SkillInfo, SkillProposal, SkillUsageRow } from '../src/types';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const DESIGN_GUIDE = '# Design\n\n组件规范\n\n## 间距\n\n- 卡片内边距 16px\n- 标题与描述间距 8px';
const READ_AT = new Date(2026, 11, 18, 12, 30).getTime();

interface FixtureData {
  installed: SkillInfo[];
  market: { name: string; description: string }[];
  lock: LockSkill[];
  lockFile: string | null;
  lockValidation: LockValidation | null;
  usage: Record<string, SkillUsageRow>;
  proposals: SkillProposal[];
  guides: Record<string, string>;
  skillsMode: 'ok' | 'fail';
  skillsDelayMs: number;
  syncDelayMs: number;
  syncResults: { name: string; ok: boolean; installed?: boolean; error?: string }[];
  readFailNames: string[];
}

function richFixture(): FixtureData {
  return {
    installed: [
      {
        name: 'core-review',
        description: '代码走查与风险核对',
        source: 'builtin',
        version: '0.9.1',
        bodyChars: 920,
        allowedTools: ['read_file'],
      },
      { name: 'note-tidy', description: '整理会议纪要与待办', source: 'builtin' },
      {
        name: 'thesis-outline',
        description: '论文提纲与章节编排',
        source: 'project',
        shadowed: ['builtin:thesis'],
        version: '2.0.0',
        bodyChars: 2310,
        requires: ['plugin-doc'],
        allowedTools: ['read_file', 'search_docs'],
      },
      {
        name: 'lab-chart',
        description: '实验数据绘图与配色',
        source: 'pack',
        version: '1.4.0',
        license: 'Apache-2.0',
        bodyChars: 1500,
        allowedTools: ['plot'],
      },
      {
        name: 'design-skill',
        description: '界面设计指南：把组件规范写进技能书',
        source: 'user',
        version: '1.2.0',
        license: 'MIT',
        requires: ['plugin-design', 'plugin-assets'],
        allowedTools: ['read_file', 'write_file'],
        bodyChars: 1840,
      },
      { name: 'slide-craft', description: '组会幻灯片结构建议', source: 'user', version: '0.3.0', bodyChars: 410 },
    ],
    market: [
      { name: 'paper-polish', description: '论文润色与学术表达检查' },
      { name: 'plot-theme', description: '一键套用组会图表样式' },
    ],
    lock: [
      {
        name: 'latex-helper',
        source: 'github:lab/skills',
        sourceType: 'git',
        skillPath: 'skills/latex-helper/SKILL.md',
        version: '1.1.0',
        computedHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
        installed: false,
      },
      {
        name: 'data-audit',
        source: 'pack:lab',
        sourceType: 'pack',
        skillPath: 'skills/data-audit/SKILL.md',
        computedHash: '1234567890abcdef1234567890abcdef',
        installed: false,
      },
      {
        name: 'installed-one',
        source: 'builtin',
        sourceType: 'builtin',
        skillPath: 'skills/installed-one/SKILL.md',
        installed: true,
      },
    ],
    lockFile: 'skills-lock.json',
    lockValidation: { ok: true, errors: [], warnings: ['来源仓库版本较旧'] },
    usage: {
      'core-review': { indexShown: 2, reads: 4, bodyTokens: 640, lastReadAt: READ_AT },
      'thesis-outline': { indexShown: 1, reads: 2, bodyTokens: 0 },
    },
    proposals: [
      {
        id: 'prop-1',
        name: 'weekly-digest',
        description: '汇总本周实验记录与下一步计划',
        reason: '在最近 3 次会话中反复整理周报',
        signals: ['周报', '实验记录', '下一步'],
        status: 'pending',
        createdAt: Date.UTC(2026, 11, 15, 2, 0),
        updatedAt: Date.UTC(2026, 11, 17, 8, 0),
        seen: 4,
        question: '每周五帮我把这周实验记录整理成周报，并列出下周计划',
        evidence: '会话 1：请整理本周实验记录\n会话 2：按周报格式汇总',
      },
      {
        id: 'prop-2',
        name: 'citation-check',
        description: '检查参考文献格式与引用完整性',
        reason: '多次请求核对引用格式',
        signals: ['引用', '格式'],
        status: 'pending',
        createdAt: Date.UTC(2026, 11, 16, 3, 0),
        updatedAt: Date.UTC(2026, 11, 16, 3, 0),
        seen: 1,
      },
    ],
    guides: { 'design-skill': DESIGN_GUIDE },
    skillsMode: 'ok',
    skillsDelayMs: 0,
    syncDelayMs: 0,
    syncResults: [
      { name: 'latex-helper', ok: true, installed: true },
      { name: 'data-audit', ok: false, installed: false, error: '仓库不可达' },
    ],
    readFailNames: [],
  };
}

interface FixtureOptions extends Partial<FixtureData> {
  syncDelayMs?: number;
}

async function setupSkillsPage(page: Page, options: FixtureOptions = {}) {
  const fixture: FixtureData = { ...richFixture(), ...structuredClone(options) };
  const mutations: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const reads: Record<string, number> = {};
  const folderRequests: Record<string, unknown>[] = [];
  const now = Date.now();
  const session = {
    id: 'design-1',
    title: '设计检查',
    mode: 'normal',
    provider: 'design',
    model: 'design-model',
    pinned: 0,
    archived: 0,
    updatedAt: now,
    createdAt: now,
    workspaceId: 'ws-1',
    workspace: 'D:/毕设工坊',
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: Record<string, unknown> = {};
    if (method !== 'GET') {
      const raw = request.postData();
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = {};
        }
      }
      mutations.push({ path, method, body });
    }
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/skills' && method === 'GET') {
      if (fixture.skillsDelayMs) await new Promise((resolve) => setTimeout(resolve, fixture.skillsDelayMs));
      if (fixture.skillsMode === 'fail') return route.fulfill({ status: 500, json: { error: '技能服务暂时不可用' } });
      return route.fulfill({ json: { installed: fixture.installed, market: fixture.market } });
    }
    if (path === '/api/skills/lock') {
      return route.fulfill({
        json: {
          file: fixture.lockFile,
          count: fixture.lock.length,
          skills: fixture.lock,
          validation: fixture.lockValidation ?? undefined,
        },
      });
    }
    if (path === '/api/skills/usage') return route.fulfill({ json: { usage: fixture.usage } });
    if (path === '/api/evolve/proposals') {
      return route.fulfill({ json: { proposals: fixture.proposals, pending: fixture.proposals.length, toolStats: {} } });
    }
    if (path === '/api/skills/sync' && method === 'POST') {
      if (fixture.syncDelayMs) await new Promise((resolve) => setTimeout(resolve, fixture.syncDelayMs));
      return route.fulfill({ json: { ok: true, results: fixture.syncResults } });
    }
    if (path === '/api/skills/install' && method === 'POST') {
      const name = String(body.name ?? '');
      const marketItem = fixture.market.find((item) => item.name === name);
      fixture.market = fixture.market.filter((item) => item.name !== name);
      if (marketItem && !fixture.installed.some((item) => item.name === name)) {
        fixture.installed = [...fixture.installed, { name, description: marketItem.description, source: 'pack' }];
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (/^\/api\/skills\/[^/]+\/uninstall$/.test(path) && method === 'POST') {
      const name = decodeURIComponent(path.split('/')[3] ?? '');
      fixture.installed = fixture.installed.filter((item) => item.name !== name);
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/skills/import' && method === 'POST') {
      return route.fulfill({ json: { ok: true, name: 'draft-skill' } });
    }
    if (/^\/api\/evolve\/[^/]+\/(accept|reject)$/.test(path) && method === 'POST') {
      const segments = path.split('/');
      const id = decodeURIComponent(segments[3] ?? '');
      const target = fixture.proposals.find((proposal) => proposal.id === id);
      fixture.proposals = fixture.proposals.filter((proposal) => proposal.id !== id);
      return route.fulfill({ json: { ok: true, name: target?.name } });
    }
    if (/^\/api\/skills\/[^/]+\/[^/]+\/read$/.test(path)) {
      const source = decodeURIComponent(path.split('/')[3] ?? '');
      const name = decodeURIComponent(path.split('/')[4] ?? '');
      reads[name] = (reads[name] ?? 0) + 1;
      if (fixture.readFailNames.includes(name)) return route.fulfill({ status: 500, json: { error: '说明文件暂不可读' } });
      const content =
        fixture.guides[name] ??
        `# ${name}\n\n${fixture.installed.find((item) => item.name === name && item.source === source)?.description ?? '技能指南'}`;
      return route.fulfill({ json: { name, content } });
    }
    if (path === '/api/workspaces/folders' && method === 'POST') {
      folderRequests.push(body);
      return route.fulfill({
        json: {
          path: 'D:/skills/draft',
          parent: 'D:/skills',
          folders: [{ name: 'draft', path: 'D:/skills/draft' }],
          selectable: true,
        },
      });
    }
    if (path === '/api/workspaces') return route.fulfill({ json: [{ id: 'ws-1', name: '毕设工坊', path: 'D:/毕设工坊', current: true }] });
    if (path === '/api/sessions') return route.fulfill({ json: [session] });
    if (path === '/api/v2/runs') return route.fulfill({ json: [] });
    if (/\/messages$/.test(path)) return route.fulfill({ json: [] });
    if (/\/checkpoint$/.test(path)) return route.fulfill({ json: { exists: false } });
    if (path === '/api/models') {
      return route.fulfill({ json: [{ id: 'design@design-model', provider: 'design', model: 'design-model', label: '设计模型' }] });
    }
    if (path === '/api/providers') return route.fulfill({ json: [] });
    if (path === '/api/config') {
      return route.fulfill({
        json: {
          revision: 'config-1',
          context: { maxTokens: 60000 },
          cache: { l1Threshold: 0.58, l2TtlMin: 30 },
          agent: { fallbackProviders: [], maxTurns: 30 },
          provider: {},
          taskTypes: ['默认'],
          routingTargets: [],
        },
      });
    }
    if (path === '/api/nav') return route.fulfill({ json: { items: [] } });
    if (path === '/api/commands/list') return route.fulfill({ json: { commands: [] } });
    if (path === '/api/items') return route.fulfill({ json: { items: [], projects: [] } });
    if (path === '/api/automations') return route.fulfill({ json: { automations: [], occurrences: [] } });
    if (path === '/api/plugins') return route.fulfill({ json: [] });
    if (path === '/api/plugins/diagnostics') return route.fulfill({ json: [] });
    if (path === '/api/personas') return route.fulfill({ json: [] });
    if (path === '/api/materials/capabilities') {
      return route.fulfill({
        json: {
          document: true,
          search: false,
          ocr: { image: false, pdf: false, config: { command: '', args: ['{file}', 'stdout'], pdfCommand: '', pdfArgs: [] } },
        },
      });
    }
    if (path === '/api/rules') {
      return route.fulfill({ json: { globalFiles: [], projectFiles: [], policy: [], errors: [], promptChars: 0 } });
    }
    if (path === '/api/security') {
      return route.fulfill({
        json: {
          bind: '127.0.0.1:3000',
          mutationAuthRequired: true,
          mutationTokenHeader: 'x-maharness-token',
          approvalTokenRequired: true,
          masterKey: { state: 'ready', available: true },
          credentials: { broken: [] },
          policy: {},
        },
      });
    }
    if (path === '/api/trace/stats') return route.fulfill({ json: { trace: {}, cache: {}, l1Enabled: true } });
    return route.fulfill({ json: {} });
  });
  return { fixture, mutations, reads, folderRequests };
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
}

async function openSkills(page: Page, theme: 'light' | 'dark' = 'light') {
  await setTheme(page, theme);
  await page.goto('/?view=settings');
  const tab = page.getByRole('tab', { name: '规则与技能', exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(page.getByRole('heading', { level: 1, name: '技能系统' })).toBeVisible();
}

async function checkNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    hub: Math.max(0, ...Array.from(document.querySelectorAll('.skills-root')).map((element) => element.scrollWidth - element.clientWidth)),
    sheets: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.skills-sheet')).map((element) => element.scrollWidth - element.clientWidth),
    ),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.hub).toBeLessThanOrEqual(1);
  expect(overflow.sheets).toBeLessThanOrEqual(1);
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

function cardByName(page: Page, name: string) {
  return page.locator('.skills-card').filter({ has: page.getByRole('button', { name, exact: true }) });
}

test('技能书阁桌面：索引条、来源书架、校样笺、装订清单与市场征订单', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { reads } = await setupSkillsPage(page);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openSkills(page);

  await expect(page.getByText('工作区 毕设工坊 可用的技能，以及全局已安装技能。')).toBeVisible();
  const index = page.locator('.skills-index-band');
  await expect(index.locator('.skills-index-total')).toHaveText('馆藏 6 项');
  await expect(index.locator('.skills-index-used')).toHaveText('已翻阅 2 项');
  const legend = index.locator('.skills-legend li');
  await expect(legend).toHaveCount(4);
  await expect(legend).toHaveText([/内置\s*2/, /工作区\s*1/, /技能包\s*1/, /用户\s*2/]);
  await expect(legend.locator('.skills-spine')).toHaveCount(4);
  await expect(legend.nth(0)).toHaveAttribute('data-source', 'builtin');
  await expect(legend.nth(1)).toHaveAttribute('data-source', 'project');
  await expect(legend.nth(2)).toHaveAttribute('data-source', 'pack');
  await expect(legend.nth(3)).toHaveAttribute('data-source', 'user');
  await expect(index.getByRole('button', { name: '导入技能文件夹', exact: true })).toBeVisible();
  await expect(index.getByRole('textbox', { name: '搜索技能' })).toHaveAttribute('placeholder', '搜索技能…');

  const children = await page.locator('.skills-root').evaluate((root) => Array.from(root.children).map((child) => child.className));
  expect(children).toEqual([
    'skills-index-band',
    'skills-proof-section',
    'skills-binding',
    'skills-shelf',
    'skills-shelf',
    'skills-shelf',
    'skills-shelf',
    'skills-market',
    'skills-market',
  ]);

  const proof = page.locator('.skills-proof-section');
  await expect(proof.getByRole('heading', { level: 2, name: '待确认的技能提案 · 2' })).toBeVisible();
  await expect(proof.locator('.skills-proof')).toHaveCount(2);
  const weekly = proof.locator('.skills-proof').filter({ hasText: 'weekly-digest' });
  await expect(weekly.locator('.skills-proof-name')).toHaveText('weekly-digest');
  await expect(weekly.locator('.skills-proof-seen')).toHaveText('第 4 次');
  await expect(weekly.locator('.skills-proof-signal')).toHaveText(['周报', '实验记录', '下一步']);
  await expect(weekly).toContainText('汇总本周实验记录与下一步计划');
  await expect(weekly).toContainText('在最近 3 次会话中反复整理周报 · 触发：每周五帮我把这周实验记录整理成周报');
  const evidence = weekly.locator('.skills-proof-evidence');
  await expect(evidence).not.toHaveAttribute('open');
  await expect(evidence.locator('pre')).toBeHidden();
  await evidence.getByText('查看校样依据', { exact: true }).click();
  await expect(evidence.locator('pre')).toContainText('会话 1：请整理本周实验记录');
  const citation = proof.locator('.skills-proof').filter({ hasText: 'citation-check' });
  await expect(citation.locator('.skills-proof-seen')).toHaveCount(0);
  await expect(citation).not.toContainText('查看校样依据');

  const binding = page.locator('.skills-binding');
  await expect(binding.getByRole('heading', { level: 2, name: '锁文件 · 待安装 2/3' })).toBeVisible();
  await expect(binding.locator('.skills-binding-file')).toHaveText('skills-lock.json');
  await expect(binding.locator('.skills-binding-progress')).toHaveText('已装 1 / 3');
  await expect(binding.locator('.skills-binding-meter-fill')).toHaveAttribute('style', /width: 33%/);
  await expect(binding.locator('.skills-binding-warnings')).toHaveText('提示：来源仓库版本较旧');
  await expect(binding.locator('.skills-binding-row')).toHaveCount(2);
  const latexRow = binding.locator('.skills-binding-row').filter({ hasText: 'latex-helper' });
  await expect(latexRow).toContainText('github:lab/skills');
  await expect(latexRow).toContainText('skills/latex-helper/SKILL.md · v1.1.0 · sha256 a1b2c3d4e5f6…');
  await expect(latexRow).toContainText('未安装');
  await expect(binding.locator('.skills-binding-row').filter({ hasText: 'data-audit' })).toContainText('未安装');

  const shelves = page.locator('.skills-shelf');
  await expect(shelves.getByRole('heading', { level: 2 })).toHaveText([
    '已安装 · 内置 · 2',
    '已安装 · 工作区 · 1',
    '已安装 · 技能包 · 1',
    '已安装 · 用户 · 2',
  ]);
  await expect(page.locator('.skills-card')).toHaveCount(6);
  const coreCard = cardByName(page, 'core-review');
  await expect(coreCard).toHaveAttribute('data-source', 'builtin');
  await expect(coreCard.locator('.skills-version')).toHaveText('v0.9.1');
  await expect(coreCard.locator('.skills-card-desc')).toHaveText('代码走查与风险核对');
  await expect(coreCard.locator('.skills-card-usage')).toHaveText('索引 2 · 读取 4 · 640 tok');
  await expect(coreCard.getByRole('button', { name: '卸载', exact: true })).toHaveCount(0);
  const noteCard = cardByName(page, 'note-tidy');
  await expect(noteCard.locator('.skills-version')).toHaveCount(0);
  await expect(noteCard.locator('.skills-card-usage')).toHaveText('尚未翻阅');
  const thesisCard = cardByName(page, 'thesis-outline');
  await expect(thesisCard).toHaveAttribute('data-source', 'project');
  await expect(thesisCard.locator('.skills-shadowed')).toHaveText('覆盖 builtin:thesis');
  await expect(thesisCard.locator('.skills-card-usage')).toHaveText('索引 1 · 读取 2');
  await expect(thesisCard.getByRole('button', { name: '卸载', exact: true })).toHaveCount(0);
  const designCard = cardByName(page, 'design-skill');
  await expect(designCard).toHaveAttribute('data-source', 'user');
  await expect(designCard.locator('.skills-card-usage')).toHaveText('尚未翻阅');
  await expect(designCard.getByRole('button', { name: '卸载', exact: true })).toBeVisible();
  await expect(cardByName(page, 'lab-chart')).toHaveAttribute('data-source', 'pack');
  await expect(cardByName(page, 'slide-craft').getByRole('button', { name: '卸载', exact: true })).toBeVisible();

  const market = page.locator('.skills-market[data-market="local"]');
  await expect(market.getByRole('heading', { level: 2, name: '技能市场' })).toBeVisible();
  await expect(market.locator('.skills-market-count')).toHaveText('2 项可安装');
  await expect(market.locator('.skills-market-row')).toHaveCount(2);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await expect(page.locator('.skills-market-row').filter({ hasText: 'paper-polish' })).toContainText('论文润色与学术表达检查');

  await checkNoOverflow(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-1440-light.png') });
  await page
    .locator('.settings-scroll [data-slot="scroll-area-viewport"]')
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await page.screenshot({ path: testInfo.outputPath('skills-1440-light-lower.png') });
  await page.locator('.settings-scroll [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));

  await page.getByRole('button', { name: 'design-skill', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'design-skill' })).toBeVisible();
  await expect(dialog.getByText('用户 · 界面设计指南：把组件规范写进技能书', { exact: true })).toBeVisible();
  await expect(dialog.locator('.skills-sheet-meta dt')).toHaveText(['来源', '版本', '正文字数', '许可', '依赖', '工具']);
  await expect(dialog.locator('.skills-sheet-meta dd')).toHaveText([
    '用户',
    'v1.2.0',
    '1,840 字',
    'MIT',
    'plugin-design · plugin-assets',
    'read_file · write_file',
  ]);
  await expect(dialog.locator('.skills-usage-none')).toHaveText('尚未翻阅');
  await expect(dialog.locator('.skills-reader')).toContainText('SKILL.md');
  await expect(dialog.locator('.skills-reader')).toContainText('组件规范');
  await expect.poll(() => reads['design-skill'] ?? 0).toBe(1);
  await dialog.getByRole('button', { name: '重新读取指南', exact: true }).click();
  await expect.poll(() => reads['design-skill'] ?? 0).toBe(2);
  await expect(dialog.locator('.skills-reader')).toContainText('组件规范');
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\r\n/g, '\n')).toBe(DESIGN_GUIDE);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-sheet-1440.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('button', { name: 'thesis-outline', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'thesis-outline' })).toBeVisible();
  await expect(dialog.locator('.skills-sheet-meta dt')).toHaveText(['来源', '版本', '正文字数', '依赖', '工具', '覆盖']);
  await expect(dialog.locator('.skills-sheet-meta dd')).toHaveText([
    '工作区',
    'v2.0.0',
    '2,310 字',
    'plugin-doc',
    'read_file · search_docs',
    'builtin:thesis',
  ]);
  await expect(dialog.locator('.skills-usage-card')).toContainText('索引');
  await expect(dialog.locator('.skills-usage-card')).toContainText('1');
  await expect(dialog.locator('.skills-usage-card')).toContainText('读取');
  await expect(dialog.locator('.skills-usage-card')).toContainText('2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(320);
  await page.locator('.settings-scroll [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-1440-dark.png') });
  await page
    .locator('.settings-scroll [data-slot="scroll-area-viewport"]')
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await page.screenshot({ path: testInfo.outputPath('skills-1440-dark-lower.png') });
});

test('提案采纳/忽略与锁文件部分成功同步保留原文案和请求', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { mutations } = await setupSkillsPage(page, { syncDelayMs: 350 });
  await openSkills(page);

  const weekly = page.locator('.skills-proof').filter({ hasText: 'weekly-digest' });
  await weekly.getByRole('button', { name: '采纳', exact: true }).click();
  await expect(page.getByText('已采纳为技能：weekly-digest', { exact: true })).toBeVisible();
  await expect.poll(() => mutations.some((item) => item.path === '/api/evolve/prop-1/accept' && item.method === 'POST')).toBe(true);
  await expect(page.locator('.skills-proof-section').getByRole('heading', { level: 2 })).toHaveText('待确认的技能提案 · 1');
  await expect(page.locator('.skills-proof').filter({ hasText: 'weekly-digest' })).toHaveCount(0);

  const citation = page.locator('.skills-proof').filter({ hasText: 'citation-check' });
  await citation.getByRole('button', { name: '忽略', exact: true }).click();
  await expect(page.getByText('已忽略该提案', { exact: true })).toBeVisible();
  await expect.poll(() => mutations.some((item) => item.path === '/api/evolve/prop-2/reject' && item.method === 'POST')).toBe(true);
  await expect(page.locator('.skills-proof-section')).toHaveCount(0);

  const syncButton = page.locator('.skills-sync-btn');
  await expect(syncButton).toBeEnabled();
  await syncButton.click();
  await expect(syncButton).toBeDisabled();
  await expect(syncButton.locator('[role="status"]')).toBeVisible();
  await expect(page.getByText('同步完成 1 个，1 个失败：仓库不可达', { exact: true })).toBeVisible();
  await expect(syncButton).toBeEnabled();
  const syncCall = mutations.find((item) => item.path === '/api/skills/sync');
  expect(syncCall).toMatchObject({ method: 'POST', body: {} });
});

test('锁文件校验失败显示淡红便条、warnings 并禁用同步', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupSkillsPage(page, {
    lockValidation: { ok: false, errors: ['缺少 version 字段', '来源仓库校验失败'], warnings: ['来源仓库版本较旧'] },
  });
  await openSkills(page);
  const binding = page.locator('.skills-binding');
  await expect(binding.getByText('技能锁文件校验失败', { exact: true })).toBeVisible();
  await expect(binding).toContainText('缺少 version 字段；来源仓库校验失败');
  await expect(binding.locator('.skills-binding-warnings')).toHaveText('提示：来源仓库版本较旧');
  await expect(binding.locator('.skills-sync-btn')).toBeDisabled();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-lock-invalid-1440.png') });
});

test('锁文件超过 12 项显示真实剩余计数与搜索不匹配提示', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const lock: LockSkill[] = Array.from({ length: 14 }, (_, index) => ({
    name: `locked-${String(index + 1).padStart(2, '0')}`,
    source: 'github:lab/skills',
    sourceType: 'git',
    skillPath: `skills/locked-${index + 1}/SKILL.md`,
    installed: false,
  }));
  await setupSkillsPage(page, {
    lock,
    lockValidation: { ok: true, errors: [], warnings: [] },
  });
  await openSkills(page);
  const binding = page.locator('.skills-binding');
  await expect(binding.getByRole('heading', { level: 2, name: '锁文件 · 待安装 14/14' })).toBeVisible();
  await expect(binding.locator('.skills-binding-row')).toHaveCount(12);
  await expect(binding.locator('.skills-binding-more')).toHaveText('已显示 12 项，另有 2 项');
  await page.getByRole('textbox', { name: '搜索技能' }).fill('nomatch');
  await expect(binding.locator('.skills-binding-row')).toHaveCount(0);
  await expect(binding.locator('.skills-binding-empty')).toHaveText('清单中的待装项与当前搜索不匹配。');
});

test('搜索快捷键、过滤计数、空态、安装与卸载确认', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { mutations } = await setupSkillsPage(page);
  await openSkills(page);
  const search = page.getByRole('textbox', { name: '搜索技能' });
  await expect(search).toBeVisible();

  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await page.keyboard.type('论文');
  await expect(search).toHaveValue('论文');
  await expect(page.locator('.skills-match')).toHaveText('馆藏匹配 1 项 · 市场匹配 1 项');
  await expect(page.locator('.skills-shelf')).toHaveCount(1);
  await expect(page.locator('.skills-shelf').getByRole('heading', { level: 2 })).toHaveText('已安装 · 工作区 · 1');
  await expect(cardByName(page, 'thesis-outline')).toBeVisible();
  await expect(cardByName(page, 'design-skill')).toHaveCount(0);
  await expect(page.locator('.skills-market-row')).toHaveCount(1);
  await expect(page.locator('.skills-market-row').filter({ hasText: 'paper-polish' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');

  await search.fill('zzz');
  await expect(page.getByTestId('skills-empty')).toBeVisible();
  await expect(page.getByText('没有匹配的技能', { exact: true })).toBeVisible();
  await expect(page.getByText('没有找到「zzz」，换个关键词试试。', { exact: true })).toBeVisible();
  await expect(page.locator('.skills-market[data-market="local"] .skills-market-none')).toHaveText('市场里没有匹配的技能。');
  await expect(page.locator('.skills-market[data-market="local"]')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-search-empty-1440.png') });
  await page.getByRole('button', { name: '清空搜索', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.locator('.skills-card')).toHaveCount(6);
  await expect(page.locator('.skills-market-row')).toHaveCount(2);

  const marketRow = page.locator('.skills-market-row').filter({ hasText: 'plot-theme' });
  await marketRow.getByRole('button', { name: '安装', exact: true }).click();
  await expect(page.getByText('已安装 plot-theme', { exact: true })).toBeVisible();
  expect(mutations.find((item) => item.path === '/api/skills/install')).toMatchObject({
    method: 'POST',
    body: { name: 'plot-theme' },
  });
  await expect(page.locator('.skills-index-total')).toHaveText('馆藏 7 项');
  await expect(page.locator('.skills-market-row')).toHaveCount(1);
  await expect(page.locator('.skills-shelf').filter({ hasText: '技能包' }).getByRole('heading', { level: 2 })).toHaveText(
    '已安装 · 技能包 · 2',
  );
  await expect(cardByName(page, 'plot-theme')).toBeVisible();

  for (const name of ['core-review', 'thesis-outline', 'lab-chart', 'note-tidy']) {
    await expect(cardByName(page, name).getByRole('button', { name: '卸载', exact: true })).toHaveCount(0);
  }
  const designCard = cardByName(page, 'design-skill');
  await designCard.getByRole('button', { name: '卸载', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('heading', { name: '请确认' })).toBeVisible();
  await expect(confirm).toContainText('卸载技能「design-skill」？它的说明文件会一起删掉。');
  await confirm.getByRole('button', { name: '再想想', exact: true }).click();
  await expect(confirm).toBeHidden();
  expect(mutations.some((item) => item.path.endsWith('/uninstall'))).toBe(false);

  await designCard.getByRole('button', { name: '卸载', exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '卸载', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect
    .poll(() => mutations.some((item) => item.path === '/api/skills/design-skill/uninstall' && item.method === 'POST'))
    .toBe(true);
  await expect(cardByName(page, 'design-skill')).toHaveCount(0);
  await expect(page.locator('.skills-index-total')).toHaveText('馆藏 6 项');
});

test('加载骨架、加载失败与空态导入流程', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupSkillsPage(page, { skillsMode: 'fail', skillsDelayMs: 600 });
  await setTheme(page, 'light');
  await page.goto('/?view=settings');
  await page.getByRole('tab', { name: '规则与技能', exact: true }).click();
  await expect(page.locator('.skills-skeleton')).toBeVisible();
  await expect(page.locator('.skills-index-band')).toHaveCount(0);
  await expect(page.getByTestId('skills-empty')).toHaveCount(0);
  await expect(page.getByText('技能加载失败', { exact: true })).toBeVisible();
  await expect(page.getByText('技能服务暂时不可用', { exact: true })).toBeVisible();
  await expect(page.locator('.skills-skeleton')).toHaveCount(0);
});

test('空态保留原文案并可通过文件夹选择导入技能', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { mutations, folderRequests } = await setupSkillsPage(page, {
    installed: [],
    market: [],
    lock: [],
    lockFile: null,
    lockValidation: null,
    usage: {},
    proposals: [],
  });
  await openSkills(page);
  await expect(page.getByTestId('skills-empty')).toBeVisible();
  await expect(page.getByText('暂无已安装技能', { exact: true })).toBeVisible();
  await expect(page.getByText('从技能市场安装，或同步技能锁文件。', { exact: true })).toBeVisible();
  await expect(page.locator('.skills-index-total')).toHaveText('馆藏 0 项');
  await expect(page.locator('.skills-shelf')).toHaveCount(0);
  await expect(page.locator('.skills-market[data-market="local"]')).toHaveCount(0);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-empty-1440.png') });

  await page.getByRole('button', { name: '导入技能文件夹', exact: true }).click();
  const picker = page.getByRole('dialog');
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('heading', { name: '选择文件夹' })).toBeVisible();
  const pickButton = picker.getByRole('button', { name: '选择此文件夹', exact: true });
  await expect(pickButton).toBeEnabled();
  await pickButton.click();
  await expect(page.getByText('已导入 draft-skill', { exact: true })).toBeVisible();
  expect(folderRequests.length).toBeGreaterThan(0);
  expect(mutations.find((item) => item.path === '/api/skills/import')).toMatchObject({
    method: 'POST',
    body: { path: 'D:/skills/draft' },
  });
  await expect(picker).toBeHidden();
});

test('指南读取失败保留错误并允许重新读取', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { reads } = await setupSkillsPage(page, { readFailNames: ['design-skill'] });
  await openSkills(page);
  await page.getByRole('button', { name: 'design-skill', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('指南读取失败', { exact: true })).toBeVisible();
  await expect(dialog.getByText('说明文件暂不可读', { exact: true })).toBeVisible();
  await expect.poll(() => reads['design-skill'] ?? 0).toBe(1);
  await dialog.getByRole('button', { name: '重新读取指南', exact: true }).click();
  await expect.poll(() => reads['design-skill'] ?? 0).toBe(2);
  await expect(dialog.getByText('指南读取失败', { exact: true })).toBeVisible();
});

test('768px 技能书阁与抽屉无横向溢出且可访问', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await setupSkillsPage(page);
  await openSkills(page);
  await expect(page.locator('.skills-card')).toHaveCount(6);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-768.png') });
  await page.getByRole('button', { name: 'design-skill', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.skills-reader')).toContainText('组件规范');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-sheet-768.png') });
});

test('390px 移动端目录卡单列、索引条换行与全宽抽屉', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupSkillsPage(page);
  await openSkills(page);
  const cards = page.locator('.skills-shelf').filter({ hasText: '已安装 · 内置 · 2' }).locator('.skills-card');
  await expect(cards).toHaveCount(2);
  const first = await cards.nth(0).boundingBox();
  const second = await cards.nth(1).boundingBox();
  expect(first && second).toBeTruthy();
  if (first && second) {
    expect(Math.abs(second.x - first.x)).toBeLessThan(2);
    expect(second.y).toBeGreaterThan(first.y + first.height - 2);
    expect(first.width).toBeGreaterThan(300);
  }
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-390.png') });
  await page.getByRole('button', { name: 'design-skill', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const sheet = page.locator('.skills-sheet');
  await expect(sheet).toHaveClass(/skills-sheet/);
  const box = await sheet.boundingBox();
  expect(box).toBeTruthy();
  if (box) {
    // 抽屉宽度取 100vw，Chromium 亚像素偶发算出 390.000015，按像素取整再判未溢出。
    expect(Math.round(box.width)).toBeLessThanOrEqual(390);
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(380);
  }
  await expect(dialog.locator('.skills-sheet-meta')).toContainText('plugin-design · plugin-assets');
  const scrollFits = await dialog
    .locator('[data-slot="scroll-area-viewport"]')
    .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
  expect(scrollFits).toBe(true);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('skills-sheet-390.png') });
});
