import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { backupCenterFixture } from './backup-fixture';
import { observabilityMock } from './observability-fixture';
import { securityCenterFixture } from './security-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const TABS = ['通用', '模型', '对话与上下文', '记忆', '规则与技能', 'MCP 服务', '权限与审计', '观测与成本', '备份与恢复', '高级'];

const memoryStats = {
  total: 0,
  active: 0,
  pinned: 0,
  expired: 0,
  revoked: 0,
  blocks: 0,
  limits: { factsPerTenant: 500, blocksPerTenant: 32, factTextMax: 1000, blockNameMax: 64, blockContentMax: 2000 },
};

const provider = {
  id: 'design',
  label: '设计模型',
  baseUrl: 'https://example.test/v1',
  model: 'design-model',
  protocol: 'openai',
  priceIn: 0,
  priceOut: 0,
  enabled: true,
  hasKey: true,
  apiKeyMasked: 'sk-***',
  toolCheck: { status: 'unknown' },
  createdAt: 1,
  updatedAt: 8,
};
const backupProvider = {
  ...provider,
  id: 'backup',
  label: '备用模型',
  baseUrl: 'https://backup.example.test/v1',
  model: 'backup-model',
  priceIn: 0.2,
  priceOut: 0.8,
  updatedAt: 9,
};
const initialConfig = {
  revision: 'config-1',
  context: { maxTokens: 60000 },
  cache: { l1Threshold: 0.58, l2TtlMin: 30 },
  agent: { fallbackProviders: [], maxTurns: 30 },
  provider: {},
  taskTypes: ['默认', '代码'],
  routingTargets: [{ value: 'design@design-model', label: '设计模型', vision: true, contextWindow: 64000 }],
};
const stats = {
  overview: { sessions: 2, messages: 18, tokensIn: 2000, tokensOut: 500, cost: 0.02, truncations: 1 },
  process: { steps: 10, llmCalls: 5, toolCalls: 5, cost: 0.02 },
  context: {
    maxTokens: 60000,
    quality: { injections: 4, compactions: 1, truncations: 1, modelRoutes: 1, reasoningHints: 0, toolDefinitions: 20, toolDefBytes: 7000 },
  },
  cache: {
    l1Enabled: true,
    l1Threshold: 0.58,
    l2TtlMin: 30,
    l1: { hits: 2, misses: 8, rate: 20 },
    l2: { hits: 4, misses: 6, rate: 40 },
    l3: { hits: 1, tokens: 300, realHits: 0, realTokens: 0, realMissTokens: 0, realRate: 0 },
    overall: { served: 6, rate: 30 },
    savedCost: 0.01,
  },
};

async function setup(page: Page) {
  let sessions = ['设计检查', '历史会话'].map((title, index) => ({
    id: `design-${index}`,
    title,
    mode: 'normal',
    provider: 'design',
    model: 'design-model',
    pinned: 0,
    archived: 0,
    updatedAt: Date.now(),
    createdAt: Date.now(),
  }));
  const models = [
    { id: 'design@design-model', provider: 'design', model: 'design-model', label: '设计模型', reasoning: true, contextWindow: 128000 },
    { id: 'backup@backup-model', provider: 'backup', model: 'backup-model', label: '备用模型', reasoning: true, contextWindow: 64000 },
  ];
  let config = structuredClone(initialConfig);
  let enginesRevision = 1;
  let localEngines = {
    revision: 'engines-1',
    engines: [] as Record<string, unknown>[],
    errors: [] as string[],
    enabled: 0,
    writable: 0,
  };
  let permission = {
    workspace: 'D:/workspace',
    profile: 'standard',
    revision: 0,
    pluginDevelopment: { enabled: false, permissions: ['workspace.read', 'workspace.write'], dependencies: [] as string[] },
    allowedPluginDependencies: [] as string[],
  };
  const security = securityCenterFixture();
  const mutations: { path: string; method: string; body: Record<string, unknown> }[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = method === 'GET' ? {} : (request.postDataJSON() ?? {});
    if (method !== 'GET') mutations.push({ path, method, body });
    let data: unknown = {};
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/commands/list')
      data = {
        commands: [
          { name: 'help', usage: '', description: '列出全部可用命令', source: 'builtin' },
          { name: 'model', usage: '<名称>', description: '切换模型', source: 'builtin' },
        ],
      };
    else if (path === '/api/sessions') data = sessions;
    else if (/\/api\/sessions\/design-\d$/.test(path) && method === 'PATCH') {
      sessions = sessions.map((session) => (session.id === path.split('/').pop() ? { ...session, ...body } : session));
      data = sessions.find((session) => session.id === path.split('/').pop());
    } else if (/\/messages$/.test(path)) data = [];
    else if (/\/checkpoint$/.test(path)) data = { exists: false };
    else if (path === '/api/models') data = models;
    else if (path === '/api/cache/hints') data = method === 'GET' ? { hints: [] } : { ok: true, hints: [] };
    else if (path === '/api/providers/models')
      data = {
        models: [{ id: 'vision-model', vision: true, tools: true, reasoning: false, contextWindow: 128000, priceIn: 0.2, priceOut: 0.8 }],
      };
    else if (path === '/api/providers/test') data = { ok: true, latencyMs: 28 };
    else if (path === '/api/providers/design/tool-check') data = { status: 'confirmed', checkedAt: Date.now() };
    else if (path === '/api/providers') data = method === 'GET' ? [provider, backupProvider] : { ...provider, ...body };
    else if (path === '/api/providers/design' || path === '/api/providers/backup') data = { ...provider, ...body };
    else if (path === '/api/items') data = { items: [], projects: [] };
    else if (path === '/api/workbench/summary')
      data = {
        schemaVersion: 1,
        today: new Date().toISOString().slice(0, 10),
        todayItems: [],
        overdue: [],
        upcoming: [],
        unscheduled: [],
        pendingAutomations: [],
        automations: [],
        recentRuns: [],
        artifacts: [],
        projects: [],
        notes: [],
        metrics: {
          schemaVersion: 1,
          firstTaskSuccessRate: null,
          takeoverRate: null,
          recoveredAfterFailureRate: null,
          automaticRecoveryRate: null,
          invalidToolCalls: 0,
          duplicateToolCalls: 0,
          capabilitySelectionFailures: 0,
          durationMs: 0,
          modelCalls: 0,
          costUsd: 0,
        },
      };
    else if (path === '/api/mcp/servers') data = { ok: true, servers: [] };
    else if (path === '/api/mcp/prompt-templates') data = { ok: true, templates: [] };
    else if (path === '/api/skills/security/policy')
      data = {
        ok: true,
        policy: { blockThreshold: 'critical', ackThreshold: 'high', signatureMode: 'warn', trustedPublishers: [], updatedAt: 1 },
      };
    else if (path === '/api/automations') data = { automations: [], occurrences: [] };
    else if (path === '/api/v2/runs') data = [];
    else if (path === '/api/v2/workspace/plugin-development' && method === 'PUT') {
      permission = {
        ...permission,
        revision: permission.revision + 1,
        pluginDevelopment: {
          enabled: Boolean(body.enabled),
          permissions: (body.permissions as string[]) ?? [],
          dependencies: (body.dependencies as string[]) ?? [],
        },
      };
      data = permission;
    } else if (path === '/api/v2/workspace/permissions') {
      if (method === 'PUT') {
        permission = { ...permission, profile: String(body.profile), revision: permission.revision + 1 };
      }
      data = permission;
    } else if (path === '/api/config') {
      if (method === 'PATCH') {
        config = {
          ...config,
          ...body,
          context: { ...config.context, ...(body.context as object) },
          cache: { ...config.cache, ...(body.cache as object) },
          agent: { ...config.agent, ...(body.agent as object) },
        };
        data = { ok: true, revision: 'config-2' };
      } else data = config;
    } else if (path === '/api/local-engines') {
      if (method === 'PUT') {
        const engines = Array.isArray(body.engines) ? (body.engines as Record<string, unknown>[]) : [];
        enginesRevision += 1;
        localEngines = {
          revision: `engines-${enginesRevision}`,
          engines,
          errors: [],
          enabled: engines.filter((engine) => engine.enabled === true).length,
          writable: engines.filter((engine) => engine.enabled === true && engine.allowWrite === true).length,
        };
        data = { ok: true, revision: localEngines.revision };
      } else data = localEngines;
    } else if (path === '/api/local-engines/probe') {
      const id = String(body.id ?? '');
      const engine = localEngines.engines.find((item) => item.id === id);
      data = {
        ok: true,
        engineId: id,
        command: typeof engine?.command === 'string' ? engine.command : '',
        resolvedPath: '/opt/fake-agent',
        durationMs: 3,
        checkedAt: Date.now(),
      };
    } else if (path === '/api/stats') data = stats;
    else if (path === '/api/plugins')
      data = [
        {
          id: 'design-plugin',
          name: '示例插件',
          version: '1.0.0',
          state: 'started',
          description: '检查插件交互与布局',
          caps: ['tool'],
          watched: true,
        },
      ];
    else if (path === '/api/plugins/diagnostics') data = [];
    else if (path === '/api/nav') data = { items: [] };
    else if (path === '/api/trace/stats') data = { trace: {}, cache: {}, l1Enabled: true };
    else if (path === '/api/materials/capabilities')
      data = {
        document: true,
        search: false,
        ocr: {
          image: false,
          pdf: false,
          config: { command: '', args: ['{file}', 'stdout'], pdfCommand: '', pdfArgs: ['-png', '-r', '150', '{input}', '{outDir}/page'] },
        },
      };
    else if (path === '/api/document/ocr' && method === 'PUT') data = { ok: true };
    else if (path === '/api/personas')
      data = [
        { id: 'design-persona', name: '代码助手', enabled: true, content: '准确、简洁地解释代码。' },
        { id: 'writing-persona', name: '写作助手', enabled: false, content: '把复杂概念讲得平实。' },
      ];
    else if (path === '/api/security')
      data = {
        bind: '127.0.0.1:3000',
        mutationAuthRequired: true,
        mutationTokenHeader: 'x-maharness-token',
        approvalTokenRequired: true,
        masterKey: { state: 'ready', available: true },
        credentials: { broken: [] },
        policy: {},
      };
    else if (path === '/api/security/center') data = security.center;
    else if (path === '/api/security/secrets') data = security.secrets;
    else if (path === '/api/security/audit') data = security.auditPage;
    else if (path === '/api/maintenance/db') data = backupCenterFixture();
    else if (path === '/api/skills')
      data = { installed: [{ name: 'design-skill', description: '界面设计指南', source: 'user' }], market: [] };
    else if (path === '/api/skills/market/search') data = { ok: true, total: 0, page: 1, pageSize: 20, items: [] };
    else if (path === '/api/skills/user/design-skill/read') data = { content: '# Design\n\n组件规范' };
    else if (path === '/api/skills/lock') data = { skills: [] };
    else if (path === '/api/rules')
      data = {
        globalFiles: [{ name: 'global.md', content: '全局规则正文' }],
        projectFiles: [{ name: 'AGENTS.md', content: '项目规则正文' }],
        policy: [],
        errors: [],
        promptChars: 12,
        policyRevisions: { global: 'global-1', project: 'project-1' },
        ruleFileRevisions: {
          global: { 'global.md': 'global-file-1', 'new-rule.md': 'missing' },
          project: { 'AGENTS.md': 'project-file-1' },
        },
      };
    else if (path === '/api/workspaces') data = [{ id: 'workspace', path: 'D:/workspace', current: true }];
    else if (path === '/api/memory') data = { facts: [], total: 0, stats: memoryStats };
    else if (path === '/api/memory/blocks') data = { blocks: [], stats: memoryStats };
    else if (path === '/api/files/tree') data = { entries: [{ name: 'README.md', type: 'file', size: 40 }] };
    else if (path === '/api/git/status') data = { repo: true, branch: 'main', ahead: 0, staged: [], changes: [] };
    else if (/\/config$/.test(path)) data = { config: {} };
    else if (/\/panel$/.test(path)) data = { title: '扩展信息', html: '<p>插件配置完整</p>' };
    data = observabilityMock(path, method, body) ?? data;
    return route.fulfill({ json: data });
  });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  return mutations;
}

async function goTab(page: Page, tab: string) {
  const trigger = page.getByRole('tab', { name: tab, exact: true });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
}

async function openSettings(page: Page, tab?: string) {
  if (await page.getByRole('button', { name: '设置', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
  }
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toBeVisible();
  if (tab) await goTab(page, tab);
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
  // 主题/页签切换的 CSS 过渡没走完时，axe 会读到中间色（如深色下 `.settings-nav-index` 半途灰 #61615f）→ 等有限动画落定再扫，上限 1.2s
  await page.evaluate(async () => {
    const deadline = Date.now() + 1200;
    while (Date.now() < deadline && document.getAnimations().some((item) => item.playState === 'running')) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  });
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
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('设置页工作间 1440 明暗视觉、索引切换与总览', async ({ page }, testInfo) => {
  await setup(page);
  await openSettings(page);
  await expect(page.getByRole('navigation', { name: '设置分类' })).toBeVisible();
  await expect(page.locator('.settings-nav-group')).toHaveText(['日常', '扩展', '系统']);
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('getting-started')).toBeVisible();
  await expect(page.getByTestId('getting-started')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('.settings-onboarding-rail li')).toHaveCount(0);
  await expect(page.getByText('流式输出')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: '自动滚动' })).toBeVisible();
  await page.getByRole('button', { name: '继续配置' }).click();
  await expect(page.locator('.settings-onboarding-rail li')).toHaveCount(4);
  await expect(page.getByText('1 · 配置模型', { exact: true })).toBeVisible();
  await expect(page.locator('.settings-capability-tile')).toHaveText([
    '文档：可用',
    '联网搜索：未启用',
    '图片 OCR：未配置',
    '扫描 PDF：未配置',
  ]);
  await expect(page.locator('.settings-brand-dot')).toHaveCount(3);
  await expect(page.getByRole('radio', { name: '苔绿', exact: true })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('settings-1440-light.png') });
  for (const [index, name] of TABS.entries()) {
    await goTab(page, name);
    await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('data-state', 'active');
    await expect(page.getByRole('tabpanel')).toBeVisible();
    if (index > 0) {
      await page.locator('.settings-scroll [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));
      await page.screenshot({ path: testInfo.outputPath(`settings-tab-${index}.png`) });
    }
  }
  await goTab(page, '通用');
  await expect(page.getByTestId('getting-started')).toHaveAttribute('data-state', 'ready');
  await page.getByRole('button', { name: '继续配置' }).click();
  await page.getByRole('switch', { name: '切换深色主题' }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect
    .poll(() =>
      page
        .locator('.settings-onboarding-foot button')
        .last()
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .toBe('rgb(236, 236, 232)');
  await checkAccessibility(page);
  await page.locator('.settings-scroll [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));
  await page.screenshot({ path: testInfo.outputPath('settings-1440-dark.png') });
  for (const name of TABS.slice(1)) {
    await goTab(page, name);
    await checkAccessibility(page);
  }
});

test('通用页启用清单与色点、Provider 线路卡与配置单', async ({ page }, testInfo) => {
  await setup(page);
  await openSettings(page);
  await page.getByRole('button', { name: '继续配置' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.locator('.settings-onboarding-rail li').nth(1)).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('button', { name: '上一步' })).toBeVisible();
  await page.getByRole('radio', { name: '墨灰', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-brand', 'ink');
  await page.getByRole('radio', { name: '苔绿', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-brand', 'moss');

  await goTab(page, '模型');
  const cards = page.locator('.provider-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveAttribute('data-state', 'ready');
  await expect(cards.first().locator('.provider-details')).not.toHaveAttribute('open', '');
  await expect(cards.first().locator('.provider-param')).toHaveCount(4);
  await expect(cards.first()).toContainText('默认模型工具能力：未验证');
  await expect(cards.first().getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(cards.first().getByRole('button', { name: /更多操作/ })).toBeVisible();
  await cards.first().locator('.provider-details summary').click();
  await expect(cards.first().locator('.provider-details')).toHaveAttribute('open', '');
  await expect(cards.first().locator('.provider-param').first()).toContainText('API Key');
  await expect(cards.first()).toContainText('输入价格 / 1M tokens');
  await cards.first().getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.locator('.provider-form-card')).toBeVisible();
  await page.locator('.settings-scroll [data-slot="scroll-area-viewport"]').evaluate((element) => element.scrollTo({ top: 0 }));
  await page.screenshot({ path: testInfo.outputPath('provider-form-1440.png') });
  await expect(page.locator('.settings-form-section')).toHaveCount(2);
  await expect(page.locator('.settings-form-section-title')).toHaveText(['身份与连接', '模型']);
  await expect(page.getByLabel('Provider 名称')).toHaveValue('设计模型');
  await page.getByText('高级：调用价格（用于成本估算，可留空）').click();
  await expect(page.getByLabel(/输入价格/)).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '新增 Provider', exact: true }).first().click();
  await expect(page.locator('.provider-presets')).toBeVisible();
  await page.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await expect(page.getByText('DeepSeek 凭据')).toBeVisible();
  await page.getByText('高级：名称 / 地址 / 协议（已自动填入）').click();
  await expect(page.getByLabel('Provider 名称')).toHaveValue('DeepSeek');
  await page.getByRole('button', { name: '取消', exact: true }).click();
});

test('模型卡把模型、思考强度与上下文收进同一张卡', async ({ page }) => {
  const mutations = await setup(page);
  await page.getByRole('combobox', { name: /切换模型/ }).click();
  await expect(page.getByText('思考强度', { exact: true })).toBeVisible();
  await expect(page.getByText('上下文', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '自动（128K）', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '高', exact: true }).click();
  await expect
    .poll(() => mutations.filter((item) => item.path === '/api/config').at(-1)?.body.agent)
    .toMatchObject({ reasoningEffort: 'high' });
  await page.getByRole('button', { name: '长上下文 128K', exact: true }).click();
  await expect.poll(() => mutations.filter((item) => item.path === '/api/config').at(-1)?.body.context).toMatchObject({ preset: 'long' });
});

test('自动模式摘要与高级折叠内保留真实统计', async ({ page }) => {
  await setup(page);
  await openSettings(page, '对话与上下文');
  await expect(page.getByText('默认平衡配置')).toBeVisible();
  await expect(page.getByText('跟随模型窗口（自动）')).toBeVisible();
  await expect(page.getByText('按供应商与模型自动选择；高级策略在「缓存与成本」统一管理')).toBeVisible();
  await page.getByTestId('context-advanced-params').locator('summary').click();
  await expect(page.locator('.settings-capacity-cell')).toHaveText([
    /60,000\s*tokens · 输入容量/,
    /30\s*轮 · 单次任务/,
    /1\s*次 · 累计截断/,
  ]);
  await expect(page.getByLabel('context.maxTokens', { exact: true })).toHaveValue('60000');
  await expect(page.getByLabel('agent.maxTurns', { exact: true })).toHaveValue('30');
  await expect(page.getByTestId('context-advanced-cache')).toHaveCount(0);
  await expect(page.getByLabel('L2 · 工具结果 TTL', { exact: true })).toHaveCount(0);
});

test('备用线路默认折叠，按开启顺序渲染并持久化', async ({ page }) => {
  const mutations = await setup(page);
  await openSettings(page, '模型');
  const details = page.getByTestId('routing-details');
  const chain = page.locator('.settings-routing-chain');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.locator('summary')).toContainText('可选 · 未启用（主线路正常时不调用）');
  await expect(page.getByRole('switch', { name: '设计模型', exact: true })).not.toBeVisible();
  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await expect(chain).toContainText('尚未启用备用线路');
  await page.getByRole('switch', { name: '设计模型', exact: true }).click();
  await expect(chain).toContainText('备用 01');
  await expect(chain).toContainText('设计模型');
  await expect(details.locator('summary')).toContainText('已启用 1 条');
  await expect(page.locator('.settings-route-row[data-on="true"]')).toContainText('备用顺序 1');
  await page.getByRole('switch', { name: '备用模型', exact: true }).click();
  await expect(chain).toContainText('备用 02');
  await expect(chain).toContainText('备用模型');
  await expect(page.locator('.settings-route-row[data-on="true"]')).toHaveCount(2);
  await expect
    .poll(() => mutations.filter((item) => item.path === '/api/config').at(-1)?.body.agent)
    .toEqual({ fallbackProviders: ['design', 'backup'] });
});

test('人设签计数、编辑弹窗字数与规则稿纸', async ({ page }) => {
  await setup(page);
  await openSettings(page, '规则与技能');
  await expect(page.getByText('共 2 条 · 1 条启用', { exact: true })).toBeVisible();
  await expect(page.locator('.settings-persona-card')).toHaveCount(2);
  await expect(page.locator('.settings-persona-card').first()).toHaveAttribute('data-on', 'true');
  await page.locator('.settings-persona-card').first().getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('提示词内容')).toHaveValue('准确、简洁地解释代码。');
  await expect(dialog.locator('.settings-persona-wordcount')).toHaveText('11 字');
  await dialog.getByLabel('提示词内容').fill('新的内容');
  await expect(dialog.locator('.settings-persona-wordcount')).toHaveText('4 字');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();

  await page.getByRole('heading', { name: '用户规则', level: 1 }).scrollIntoViewIfNeeded();
  await expect(page.locator('.settings-rule-sheet')).toHaveCount(2);
  await expect(page.locator('.settings-rule-inject')).toHaveText('当前注入 12 字符');
  await expect(page.getByLabel('规则正文')).toHaveValue('项目规则正文');
  await page.getByRole('radio', { name: '全局', exact: true }).click();
  await expect(page.getByLabel('规则正文')).toHaveValue('全局规则正文');
  await expect(page.getByRole('button', { name: '新建 .md', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保存规则', exact: true })).toBeVisible();
  await expect(page.getByTestId('rule-policy-advanced')).not.toHaveAttribute('open', '');
  await expect(page.getByRole('button', { name: '保存策略', exact: true })).not.toBeVisible();
  await page.getByTestId('rule-policy-advanced').locator('summary').click();
  await expect(page.getByRole('button', { name: '保存策略', exact: true })).toBeVisible();
});

test('技能页单一标题与高级入口签、权限开关', async ({ page }, testInfo) => {
  await setup(page);
  await openSettings(page, '规则与技能');
  await expect(page.getByRole('heading', { name: '技能系统', level: 1 })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '导入技能文件夹', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '搜索技能' })).toBeVisible();

  await goTab(page, '高级');
  await expect(page.locator('.settings-segment')).toHaveCount(4);
  await expect(page.locator('.settings-segment-title')).toHaveText(['运行与复盘', '扩展入口', '文件与本地数据', '代码智能']);
  await expect(page.locator('.settings-mode-card')).toHaveCount(0);
  await expect(page.getByText('AI 用户复盘', { exact: true })).toBeVisible();
  await expect(page.locator('.settings-review-budget-details')).not.toHaveAttribute('open', '');
  await expect(page.getByText('OCR 引擎配置', { exact: true })).toBeVisible();
  for (const name of ['插件管理', '运行记录', '缓存与成本']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: '打开JSONL 审计日志', exact: true })).toBeVisible();
  await expect(page.locator('.settings-audit-path').first()).toHaveText('data/traces');

  await goTab(page, '权限与审计');
  await expect(page.getByRole('heading', { name: '权限与审计', level: 1 })).toBeVisible();
  const securityExpert = page.getByTestId('security-expert-settings');
  await expect(securityExpert).not.toHaveAttribute('open', '');
  await expect(page.getByLabel('当前租户', { exact: true })).not.toBeVisible();
  await expect(page.getByLabel('变更凭据', { exact: true })).not.toBeVisible();
  await securityExpert.locator('summary').click();
  await expect(page.getByLabel('当前租户', { exact: true })).toBeVisible();
  await expect(page.getByLabel('变更凭据', { exact: true })).toBeVisible();
  await securityExpert.scrollIntoViewIfNeeded();
  await securityExpert.screenshot({ path: testInfo.outputPath('security-expert-1440.png') });
  await expect(page.getByTestId('security-tools')).toContainText('run_shell');
  await expect(page.getByTestId('security-plugins')).toContainText('示例插件');
  await expect(page.getByTestId('security-mcp')).toContainText('local-docs');
  await expect(page.getByTestId('security-secrets')).toContainText('coding/github-token');
  await expect(page.getByTestId('security-audit')).toContainText('secret.rotate');
  const dev = page.getByRole('switch', { name: '任务插件开发', exact: true });
  await expect(dev).not.toBeChecked();
  await dev.click();
  await page.getByRole('button', { name: '授权任务插件开发', exact: true }).click();
  await expect(dev).toBeChecked();
  const network = page.getByRole('switch', { name: '网络工具', exact: true });
  await network.click();
  await expect(network).toBeChecked();
  await checkAccessibility(page);
});

for (const [width, height] of [
  [768, 900],
  [390, 844],
] as const) {
  test(`设置页 ${width}px 各分类无横向溢出且可访问`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await setup(page);
    await openSettings(page);
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`settings-${width}.png`) });
    for (const name of TABS) {
      const tab = page.getByRole('tab', { name, exact: true });
      await tab.scrollIntoViewIfNeeded();
      await tab.click();
      await expect(page.getByRole('tabpanel')).toBeVisible();
      await checkAccessibility(page);
    }
  });
}

test('本地引擎设置：新增、测试命令、启停与删除均走本地 API', async ({ page }) => {
  const mutations = await setup(page);
  await openSettings(page, '模型');
  await expect(page.getByText('本地引擎', { exact: true })).toBeVisible();
  await expect(page.getByText(/还没有配置本地引擎/)).toBeVisible();
  await page.getByRole('button', { name: '新增引擎' }).click();
  const form = page.getByRole('form', { name: '新增本地引擎' });
  await form.getByLabel('显示名称').fill('本地假引擎');
  await form.getByLabel('引擎标识').fill('fake-engine');
  await form.getByLabel('启动命令').fill('fake-agent');
  await form.getByLabel('启动参数').fill('--run\n--json');
  await form.getByRole('button', { name: '保存引擎' }).click();
  await expect(page.getByText('本地假引擎', { exact: true })).toBeVisible();
  await expect(page.getByText('fake-agent --run --json')).toBeVisible();
  const savedPut = mutations.find((item) => item.path === '/api/local-engines' && item.method === 'PUT');
  expect(savedPut?.body.engines).toMatchObject([
    { id: 'fake-engine', command: 'fake-agent', args: ['--run', '--json'], enabled: true, maxConcurrency: 2 },
  ]);
  await page.getByRole('button', { name: '测试命令' }).click();
  await expect(page.getByText(/命令可用：\/opt\/fake-agent/)).toBeVisible();
  await page.getByRole('switch', { name: '停用本地引擎 本地假引擎' }).click();
  await expect(page.getByRole('switch', { name: '启用本地引擎 本地假引擎' })).toBeVisible();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '删除引擎', exact: true }).click();
  await expect(page.getByText(/还没有配置本地引擎/)).toBeVisible();
});
