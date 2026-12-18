/**
 * plugin-host-redesign.spec.ts —— 插件通用页外壳「插件舱」验收（2026-12-18）
 *
 * 1) 舱牌：封装纹 / 封装签 / 舱灯状态 / 独立窗口 / 刷新（重载走条 + data-reloading）；
 * 2) panel 模式「读样纸」：不再使用 Card，标题与正文在 .pl-sheet 内；
 * 3) 故障便条 .pl-fault 与空舱位 .pl-bay-empty；
 * 4) 1440 浅 / 深定妆照、axe、390 无横向溢出。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOT_DIR = 'D:/Temp/shared-acceptance-2026-12-18';
mkdirSync(SHOT_DIR, { recursive: true });

const BASE_ITEM = {
  key: 'plugin:demo-board',
  pluginId: 'demo-board',
  pluginName: 'Demo Board',
  label: '看板',
  icon: null,
  order: 1,
  mode: 'iframe' as const,
  url: '/plugin-demo/index.html',
  moduleUrl: null,
  statusUrl: null,
  statusIntervalMs: 0,
};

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

async function mockShell(page: Page, items: unknown[], theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('maharness-theme', value);
    localStorage.setItem('maharness-brand', 'moss');
  }, theme);
  await page.route('**/api/sessions*', (route) =>
    route.fulfill({
      json: [
        {
          id: 'e2e-session',
          title: '插件舱测试',
          model: 'e2e-model',
          provider: 'e2e-provider',
          mode: 'normal',
          planPending: 0,
          archived: 0,
          pinned: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: [{ id: 'e2e-provider@e2e-model', provider: 'e2e-provider', label: 'E2E Model', model: 'e2e-model' }] }),
  );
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
  await page.route('**/api/nav', (route) => route.fulfill({ json: { items } }));
}

async function openPluginPage(page: Page, label: string) {
  if (!(await page.getByRole('button', { name: '设置', exact: true }).isVisible())) {
    await page.locator('[data-slot="sidebar-trigger"]').click();
  }
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '高级', exact: true }).click();
  await page.getByRole('button', { name: label, exact: true }).click();
}

const FRAME_HTML = `<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;background:#faf7f0;color:#2b2722">
  <h2 style="margin:0 0 8px;font-size:16px">本周看板</h2>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px">
    <div style="border:1px solid #ddd6c8;border-radius:8px;padding:12px"><small>进行中</small><div style="font-size:22px">3</div></div>
    <div style="border:1px solid #ddd6c8;border-radius:8px;padding:12px"><small>今日完成</small><div style="font-size:22px">5</div></div>
    <div style="border:1px solid #ddd6c8;border-radius:8px;padding:12px"><small>待复核</small><div style="font-size:22px">2</div></div>
  </div></body></html>`;

test.describe('插件舱 · 插件通用页外壳', () => {
  test('iframe 舱：封装签、舱灯、刷新走条与截图', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const item = { ...BASE_ITEM, statusUrl: '/api/plugins/demo-board/status', statusIntervalMs: 60_000 };
    await mockShell(page, [item]);
    await page.route('**/plugin-demo/index.html*', (route) => route.fulfill({ contentType: 'text/html', body: FRAME_HTML }));
    await page.route('**/api/plugins/demo-board/status', (route) =>
      route.fulfill({ json: { text: '看板在线', detail: '3 个面板', connected: true } }),
    );
    await page.goto('/');
    await openPluginPage(page, 'Demo Board · 看板');

    const bay = page.locator('.pl-bay');
    await expect(bay).toBeVisible();
    await expect(bay.locator('.pl-seal')).toHaveAttribute('data-seal', 'iframe');
    const trust = bay.locator('[data-trust]').filter({ hasText: 'iframe 沙箱' });
    await expect(trust).toHaveAttribute('data-trust', 'iframe');
    await expect(trust).toHaveAttribute('title', /sandbox/);
    await expect(bay.locator('.pl-lamp')).toHaveAttribute('data-state', 'on');
    await expect(bay.locator('.pl-status')).toHaveText('看板在线');
    await expect(bay.locator('.pl-detail')).toHaveText('3 个面板');
    await expect(bay.locator('.pl-name')).toHaveCount(0);
    const openButton = bay.getByRole('button', { name: '独立窗口' });
    await expect(openButton).toHaveAttribute('title', '在独立窗口打开');
    const iframe = bay.getByTitle('看板', { exact: true });
    await expect(iframe).toHaveAttribute('sandbox', 'allow-same-origin allow-scripts allow-forms allow-popups allow-downloads');
    await expect(iframe).toHaveAttribute('src', /_t=0$/);
    expect(await bay.evaluate((el) => getComputedStyle(el).getPropertyValue('--pl-moss').trim())).toBe('#45664f');
    await expect(iframe.contentFrame().getByText('本周看板')).toBeVisible();

    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-iframe-1440-light.png') });
    const lightViolations = await axeSerious(page, bay);
    expect(lightViolations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);

    await bay.getByRole('button', { name: '刷新插件页面' }).click();
    await expect(bay.locator('.pl-frame')).toHaveAttribute('data-reloading', '1');
    await expect(bay.locator('.pl-reload-bar')).toHaveCount(1);
    await expect(bay.getByTitle('看板', { exact: true })).toHaveAttribute('src', /_t=1$/);
  });

  test('iframe 舱 1440 深色定妆照与 axe', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockShell(page, [BASE_ITEM], 'dark');
    await page.route('**/plugin-demo/index.html*', (route) => route.fulfill({ contentType: 'text/html', body: FRAME_HTML }));
    await page.goto('/');
    await openPluginPage(page, 'Demo Board · 看板');
    const bay = page.locator('.pl-bay');
    await expect(bay.locator('.pl-name')).toHaveText('Demo Board');
    await expect(bay.locator('.pl-lamp')).toHaveCount(0);
    expect(await bay.evaluate((el) => getComputedStyle(el).getPropertyValue('--pl-ink').trim())).toBe('#e6e0d3');
    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-iframe-1440-dark.png') });
    const violations = await axeSerious(page, bay);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
  });

  test('panel 读样纸：净化片段进入 .pl-sheet 而不是 Card', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const item = {
      ...BASE_ITEM,
      key: 'plugin:demo-panel',
      pluginId: 'demo-panel',
      pluginName: 'Demo Panel',
      label: '面板',
      mode: 'panel',
      url: '/api/plugins/demo-panel/panel',
    };
    await mockShell(page, [item]);
    await page.route('**/api/plugins/demo-panel/panel', (route) =>
      route.fulfill({
        json: {
          title: '演示面板',
          html: '<h2>本周概览</h2><p>面板内容</p><ul><li>发布清单</li><li>复盘笔记</li></ul><table><tr><th>项</th><th>值</th></tr><tr><td>A</td><td>1</td></tr></table>',
        },
      }),
    );
    await page.goto('/');
    await openPluginPage(page, 'Demo Panel · 面板');
    const bay = page.locator('.pl-bay');
    const sheet = bay.locator('.pl-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.pl-sheet-title')).toHaveText('演示面板');
    await expect(sheet.locator('.pl-sheet-body')).toContainText('面板内容');
    await expect(sheet.locator('.pl-sheet-body')).toContainText('复盘笔记');
    await expect(bay.locator('[data-slot="card"]')).toHaveCount(0);
    await expect(bay.locator('[data-trust]').filter({ hasText: '净化片段' })).toHaveAttribute('data-trust', 'panel');
    await expect(bay.locator('.pl-frame')).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-panel-1440-light.png') });
    const violations = await axeSerious(page, bay);
    expect(violations.map((v) => `${v.id}:${v.nodes.map((n) => n.html).join(' ; ')}`)).toEqual([]);
  });

  test('故障便条与空舱位', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = {
      ...BASE_ITEM,
      key: 'plugin:demo-panel',
      pluginId: 'demo-panel',
      pluginName: 'Demo Panel',
      label: '面板',
      mode: 'panel',
      url: '/api/plugins/demo-panel/panel',
    };
    const emptyModule = {
      ...BASE_ITEM,
      key: 'plugin:demo-module',
      pluginId: 'demo-module',
      pluginName: 'Demo Module',
      label: '模块',
      mode: 'module',
      url: '',
      moduleUrl: null,
    };
    await mockShell(page, [panel, emptyModule]);
    await page.route('**/api/plugins/demo-panel/panel', (route) => route.fulfill({ status: 500, json: { error: '面板端点不可用' } }));
    await page.goto('/');
    await openPluginPage(page, 'Demo Panel · 面板');
    const fault = page.locator('.pl-fault');
    await expect(fault).toBeVisible();
    await expect(fault).toContainText('插件面板加载失败');
    await expect(fault).toContainText('面板端点不可用');
    await expect(fault).toHaveAttribute('role', 'alert');
    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-panel-fault-1440-light.png') });

    await openPluginPage(page, 'Demo Module · 模块');
    const empty = page.locator('.pl-bay-empty');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText('未声明模块入口');
    await expect(empty).toContainText('插件需配置 nav.module。');
    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-empty-1440-light.png') });
  });

  test('390 窄屏无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockShell(page, [BASE_ITEM]);
    await page.route('**/plugin-demo/index.html*', (route) => route.fulfill({ contentType: 'text/html', body: FRAME_HTML }));
    await page.goto('/');
    await openPluginPage(page, 'Demo Board · 看板');
    await expect(page.locator('.pl-bay')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, 'plugin-390.png') });
  });
});
