import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { PluginDiagnostic, PluginInfo } from '../src/types';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const basePlugins: PluginInfo[] = [
  {
    id: 'document',
    name: '文档处理',
    version: '1.2.0',
    state: 'started',
    caps: ['文档', 'OCR'],
    essential: true,
    watched: true,
  },
  {
    id: 'todo',
    name: '待办事项',
    version: '1.0.4',
    state: 'loaded',
    caps: ['任务', '看板'],
    watched: true,
  },
  {
    id: 'broken-plugin',
    name: 'Broken Plugin',
    version: '0.1.0',
    state: 'error',
    caps: [],
    error: '缺少依赖插件：provider-demo',
    fixSuggestion: '请先安装并启用依赖插件「provider-demo」，然后重试。',
    watched: true,
  },
  {
    id: 'clock',
    name: '时钟工具',
    version: '0.1.0',
    state: 'stopped',
    caps: ['tool'],
    watched: true,
  },
  {
    id: 'core-mascot',
    name: '值班头像框',
    version: '1.0.0',
    state: 'stopped',
    caps: ['头像', '扩展'],
    watched: false,
  },
];

const baseDiagnostics: PluginDiagnostic[] = [
  {
    id: 'duplicate-tool',
    kind: 'conflict',
    message: '工具名 read_file 被重复注册',
    suggestion: '停用其中一个插件后重载。',
  },
];

type PluginActionRecord = { id: string; action: string };

interface FixtureOptions {
  plugins?: PluginInfo[];
  diagnostics?: PluginDiagnostic[];
}

async function setupPluginPage(page: Page, options: FixtureOptions = {}) {
  const fixture = {
    plugins: structuredClone(options.plugins ?? basePlugins),
    diagnostics: structuredClone(options.diagnostics ?? baseDiagnostics),
    actions: [] as PluginActionRecord[],
    opened: [] as string[],
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = method === 'GET' ? {} : ((request.postDataJSON() ?? {}) as Record<string, unknown>);

    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/sessions') {
      return route.fulfill({
        json: [
          {
            id: 'plugin-session',
            title: '插件管理测试',
            model: 'e2e-model',
            provider: 'e2e-provider',
            mode: 'normal',
            pinned: 0,
            archived: 0,
            createdAt: 0,
            updatedAt: 0,
          },
        ],
      });
    }
    if (/^\/api\/sessions\/[^/]+\/messages$/.test(path)) return route.fulfill({ json: [] });
    if (path === '/api/models') {
      return route.fulfill({
        json: [{ id: 'e2e-provider@e2e-model', provider: 'e2e-provider', label: 'E2E Model', model: 'e2e-model' }],
      });
    }
    if (path === '/api/providers') {
      return route.fulfill({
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
      });
    }
    if (path === '/api/nav') return route.fulfill({ json: { items: [] } });
    if (path === '/api/workspaces') return route.fulfill({ json: [] });
    if (path === '/api/commands/list') return route.fulfill({ json: { commands: [] } });
    if (path === '/api/items') return route.fulfill({ json: { items: [], projects: [] } });
    if (path === '/api/automations') return route.fulfill({ json: { automations: [], occurrences: [] } });
    if (path === '/api/v2/runs') return route.fulfill({ json: [] });
    if (path === '/api/skills') return route.fulfill({ json: { installed: [], market: [] } });
    if (path === '/api/skills/lock') return route.fulfill({ json: { skills: [] } });
    if (path === '/api/plugins/goal-plan/plan') return route.fulfill({ json: { plan: null } });
    if (path === '/api/plugins') return route.fulfill({ json: fixture.plugins });
    if (path === '/api/plugins/diagnostics') return route.fulfill({ json: fixture.diagnostics });

    const pluginMatch = path.match(/^\/api\/plugins\/([^/]+)\/(config|panel|actions|open)$/);
    if (!pluginMatch) return route.fulfill({ json: {} });
    const [, id, sub] = pluginMatch;
    if (sub === 'config') {
      const config = id === 'todo' ? { pageSize: 50, showDone: false } : {};
      return route.fulfill({ json: { config, schema: id === 'todo' ? { pageSize: { type: 'number' } } : null } });
    }
    if (sub === 'panel') {
      if (id !== 'todo') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        json: {
          title: '扩展说明',
          html: '<p>插件配置完整</p><h3>使用提示</h3><p>到点自动归档已完成事项。</p><script>window.__pluginPanelXss = true</script>',
        },
      });
    }
    if (sub === 'open') {
      fixture.opened.push(id);
      return route.fulfill({ json: { ok: true, path: `D:/workspace/maharness/plugins/${id}` } });
    }
    const action = String(body.action ?? '');
    fixture.actions.push({ id, action });
    const target = fixture.plugins.find((plugin) => plugin.id === id);
    let state = target?.state ?? 'stopped';
    if (target && action === 'enable') {
      target.state = 'started';
      state = target.state;
    } else if (target && action === 'disable') {
      target.state = 'stopped';
      state = target.state;
    } else if (action === 'uninstall') {
      fixture.plugins = fixture.plugins.filter((plugin) => plugin.id !== id);
      state = 'stopped';
    }
    return route.fulfill({ json: { ok: true, state } });
  });
  return fixture;
}

async function openPlugins(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await page.goto('/?view=plugins');
  await expect(page.getByRole('heading', { level: 1, name: '插件管理' })).toBeVisible();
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
    scroll: Math.max(
      0,
      ...Array.from(document.querySelectorAll('.plugins-hub [data-slot="scroll-area-viewport"]')).map(
        (viewport) => viewport.scrollWidth - viewport.clientWidth,
      ),
    ),
  }));
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.scroll).toBeLessThanOrEqual(1);
}

test('扩展工具墙桌面明暗主题、读数带、诊断便条与双列工具墙', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupPluginPage(page);
  await openPlugins(page);

  await expect(page.getByText('谁在出力、谁在待命、谁需要修理，一面墙看清所有扩展。')).toBeVisible();
  const readouts = page.locator('.plugins-readouts');
  await expect(readouts.locator('.plugins-readout').nth(0)).toContainText(/共\s*5\s*件/);
  await expect(readouts.locator('.plugins-readout').nth(1)).toContainText(/运行中\s*2/);
  await expect(readouts.locator('.plugins-readout').nth(2)).toContainText(/需照看\s*1/);
  await expect(readouts.locator('.plugins-readout').nth(2)).toHaveAttribute('data-attention', 'true');

  await expect(page.getByRole('heading', { level: 2, name: '运行中' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '已停止' })).toBeVisible();
  await expect(page.locator('.plugins-group-count')).toHaveText(['2', '3']);
  await expect(page.locator('.plugins-card')).toHaveCount(5);

  const documentCard = page.locator('.plugins-card').filter({ hasText: '文档处理' });
  const todoCard = page.locator('.plugins-card').filter({ hasText: '待办事项' });
  const brokenCard = page.locator('.plugins-card').filter({ hasText: 'Broken Plugin' });
  const clockCard = page.locator('.plugins-card').filter({ hasText: '时钟工具' });
  const mascotCard = page.locator('.plugins-card').filter({ hasText: '值班头像框' });
  await expect(documentCard.locator('.plugins-card-peg')).toHaveText('P-01');
  await expect(documentCard.locator('.plugins-monogram-letter')).toHaveText('文');
  await expect(todoCard.locator('.plugins-card-peg')).toHaveText('P-02');
  await expect(brokenCard.locator('.plugins-card-peg')).toHaveText('P-03');
  await expect(clockCard.locator('.plugins-card-peg')).toHaveText('P-04');
  await expect(mascotCard.locator('.plugins-card-peg')).toHaveText('P-05');
  await expect(brokenCard).toHaveAttribute('data-tone', 'error');
  await expect(brokenCard.locator('.plugins-card-fault')).toHaveText('缺少依赖插件：provider-demo');
  await expect(brokenCard.locator('.plugins-status')).toHaveText('出错');
  await expect(documentCard.locator('.plugins-status')).toHaveText('运行中');
  await expect(clockCard.locator('.plugins-status')).toHaveText('已停止');
  await expect(clockCard.getByText('内置', { exact: true })).toHaveCount(0);
  await expect(mascotCard.getByText('内置', { exact: true })).toBeVisible();

  const diagnostics = page.getByRole('status', { name: '加载诊断' });
  await expect(diagnostics).toContainText('加载诊断');
  await expect(diagnostics).toContainText('1 条');
  await expect(diagnostics).toContainText('冲突');
  await expect(diagnostics).toContainText('工具名 read_file 被重复注册');
  await expect(diagnostics).toContainText('停用其中一个插件后重载。');

  const blueprint = page.locator('.plugins-blueprint');
  await expect(blueprint.getByRole('heading', { level: 2, name: '现场扩展' })).toBeVisible();
  await expect(blueprint.getByRole('button', { name: '复制示例' })).toBeVisible();
  await expect(blueprint).toContainText('"id": "clock"');

  const firstRect = await documentCard.boundingBox();
  const secondRect = await todoCard.boundingBox();
  expect(firstRect && secondRect).toBeTruthy();
  if (firstRect && secondRect) {
    expect(Math.abs(firstRect.y - secondRect.y)).toBeLessThan(4);
    expect(secondRect.x).toBeGreaterThan(firstRect.x + firstRect.width - 2);
  }

  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('plugins-1440-light.png') });

  const viewport = page.locator('.plugins-hub [data-slot="scroll-area-viewport"]').first();
  await viewport.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(blueprint).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('plugins-blueprint-1440.png') });
  await viewport.evaluate((element) => element.scrollTo({ top: 0 }));

  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(300);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('plugins-1440-dark.png') });
});

test('斜杠聚焦搜索、Esc 清空与空结果提示', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupPluginPage(page);
  await openPlugins(page);
  const search = page.getByRole('textbox', { name: '搜索插件' });
  await expect(search).not.toBeFocused();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await page.keyboard.insertText('文档');
  await expect(search).toHaveValue('文档');
  await expect(page.locator('.plugins-match')).toHaveText('找到 1 件');
  await expect(page.locator('.plugins-card')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '文档处理', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '待办事项', exact: true })).toHaveCount(0);

  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.locator('.plugins-match')).toHaveCount(0);
  await expect(page.locator('.plugins-card')).toHaveCount(5);

  await search.fill('ocr');
  await expect(page.locator('.plugins-match')).toHaveText('找到 1 件');
  await expect(page.locator('.plugins-card')).toHaveCount(1);
  await search.fill('zzz');
  await expect(page.locator('.plugins-match')).toHaveText('找到 0 件');
  const empty = page.getByTestId('plugins-empty');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('没有匹配的插件');
  await expect(empty).toContainText('没有找到「zzz」，换个关键词试试。');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('plugins-search-empty-1440.png') });

  await empty.getByRole('button', { name: '清空搜索' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.locator('.plugins-card')).toHaveCount(5);
  await expect(empty).toHaveCount(0);
});

test('插件档案抽屉、净化面板、动作与卸载确认', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await setupPluginPage(page);
  await openPlugins(page);

  await page.getByRole('button', { name: '文档处理', exact: true }).click();
  const essentialDetail = page.getByRole('dialog');
  await expect(essentialDetail).toBeVisible();
  await expect(essentialDetail.getByRole('button', { name: '卸载', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(essentialDetail).toHaveCount(0);

  await page.getByRole('button', { name: '待办事项', exact: true }).click();
  const detail = page.getByRole('dialog');
  await expect(detail).toBeVisible();
  await expect(detail.getByText('插件档案', { exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: '待办事项' })).toBeVisible();
  await expect(detail.getByText('v1.0.4 · todo', { exact: true })).toBeVisible();
  for (const name of ['重载', '打开目录', '停用', '卸载']) {
    await expect(detail.getByRole('button', { name, exact: true })).toBeVisible();
  }

  const manifest = detail.locator('.plugins-manifest');
  await expect(manifest).toContainText('id');
  await expect(manifest).toContainText('todo');
  await expect(manifest).toContainText('loaded');
  await expect(manifest).toContainText('任务, 看板');
  await expect(detail.getByRole('heading', { name: '配置' })).toBeVisible();
  await expect(detail.getByText('1 个配置项')).toBeVisible();
  await expect(detail).toContainText('"pageSize": 50');
  await expect(detail.getByRole('heading', { name: '扩展说明' })).toBeVisible();
  await expect(detail).toContainText('插件配置完整');
  await expect(detail.locator('.plugins-panel-body script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pluginPanelXss?: boolean }).__pluginPanelXss)).toBeUndefined();

  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('plugins-sheet-1440.png') });

  await detail.getByRole('button', { name: '打开目录', exact: true }).click();
  await expect.poll(() => fixture.opened).toEqual(['todo']);

  await detail.getByRole('button', { name: '重载', exact: true }).click();
  await expect.poll(() => fixture.actions).toContainEqual({ id: 'todo', action: 'reload' });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已重载' })).toContainText('已重载（todo · loaded）');

  await detail.getByRole('button', { name: '停用', exact: true }).click();
  await expect.poll(() => fixture.actions).toContainEqual({ id: 'todo', action: 'disable' });
  await expect(detail.getByText('已停止', { exact: true }).first()).toBeVisible();
  await expect(detail.getByRole('button', { name: '启用', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '卸载', exact: true })).toBeVisible();

  await detail.getByRole('button', { name: '卸载', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('heading', { name: '请确认' })).toBeVisible();
  await expect(confirm).toContainText('卸载插件「待办事项」？插件目录会一起删掉，不可恢复。');
  await confirm.getByRole('button', { name: '再想想', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(detail).toBeVisible();
  expect(fixture.actions.filter((item) => item.action === 'uninstall')).toHaveLength(0);

  await detail.getByRole('button', { name: '卸载', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '卸载', exact: true }).click();
  await expect.poll(() => fixture.actions).toContainEqual({ id: 'todo', action: 'uninstall' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.plugins-card').filter({ hasText: '待办事项' })).toHaveCount(0);
  await expect(page.locator('.plugins-card')).toHaveCount(4);
  await expect(page.locator('.plugins-readouts')).toContainText(/共\s*4\s*件/);
});

test('蓝图复制示例写入剪贴板并在失败时给出提示', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    (window as unknown as { __copiedExample: string }).__copiedExample = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copiedExample: string }).__copiedExample = text;
        },
      },
    });
  });
  await setupPluginPage(page);
  await openPlugins(page);
  const copyButton = page.locator('.plugins-blueprint').getByRole('button', { name: '复制示例' });
  await copyButton.click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '示例已复制' })).toBeVisible();
  const copied = await page.evaluate(() => (window as unknown as { __copiedExample: string }).__copiedExample);
  expect(copied).toContain('plugins/clock/plugin.json');
  expect(copied).toContain('"id": "clock"');
  expect(copied).toContain('"name": "时钟工具"');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => Promise.reject(new Error('denied')) },
    });
  });
  await copyButton.click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '复制失败，请手动选择示例内容' })).toBeVisible();
});

test('空插件列表保留空白工具墙与蓝图，不显示假读数', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupPluginPage(page, { plugins: [], diagnostics: [] });
  await openPlugins(page);
  const empty = page.getByTestId('plugins-empty');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('暂无插件');
  await expect(empty).toContainText('插件加载后会显示在这里。');
  await expect(empty.getByRole('button')).toHaveCount(0);
  await expect(page.locator('.plugins-readouts')).toHaveCount(0);
  await expect(page.locator('.plugins-group')).toHaveCount(0);
  await expect(page.locator('.plugins-card')).toHaveCount(0);
  await expect(page.getByRole('status', { name: '加载诊断' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: '现场扩展' })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('plugins-empty-1440.png') });
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`${width}px 单列工具墙、抽屉与无横向溢出`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await setupPluginPage(page);
    await openPlugins(page);
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`plugins-${width}.png`) });

    const cards = page.locator('.plugins-card');
    const firstRect = await cards.nth(0).boundingBox();
    const secondRect = await cards.nth(1).boundingBox();
    expect(firstRect && secondRect).toBeTruthy();
    if (firstRect && secondRect) expect(secondRect.y).toBeGreaterThan(firstRect.y + firstRect.height - 2);

    await page.getByRole('button', { name: '待办事项', exact: true }).click();
    const detail = page.getByRole('dialog');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('button', { name: '重载', exact: true })).toBeVisible();
    await expect(detail.getByRole('button', { name: '卸载', exact: true })).toBeVisible();
    await checkAccessibility(page);
    await page.screenshot({ path: testInfo.outputPath(`plugins-sheet-${width}.png`) });
    await detail.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(detail).toHaveCount(0);
  });
}
