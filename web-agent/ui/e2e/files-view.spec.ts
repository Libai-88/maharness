import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { GitStatus } from '../src/git-api';
import type { TreeEntry } from '../src/files-view';
import { setupTaskPage } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const WORKSPACE = { id: 'ws-main', path: 'D:/DEEPSEEK/maharness', name: 'maharness', current: true };
const OTHER_WORKSPACE = { id: 'ws-paper', path: 'D:/DEEPSEEK/paper', name: '论文项目', current: false };

const TREE: Record<string, TreeEntry[]> = {
  '.': [
    { name: 'outputs', type: 'dir', size: 0 },
    { name: 'data', type: 'dir', size: 0 },
    { name: 'README.md', type: 'file', size: 4200 },
    { name: 'notes.md', type: 'file', size: 1200 },
    { name: 'analysis.py', type: 'file', size: 3400 },
    { name: '报告.docx', type: 'file', size: 12345 },
  ],
  outputs: [
    { name: 'MEK_特征分析.md', type: 'file', size: 8200 },
    { name: '组会汇报提纲.md', type: 'file', size: 5100 },
  ],
  data: [{ name: 'MEK_200.csv', type: 'file', size: 24000 }],
};

const CONTENTS: Record<string, string> = {
  'README.md': '# README\n\n文件内容：资料阅览台设计稿。\n',
  'notes.md': '# 随手记\n\n- 整理目录抽屉\n- 检查 Git 便签\n',
  'analysis.py': 'def main():\n    print("hello")\n',
  'outputs/MEK_特征分析.md':
    '# MEK 特征分析\n\n## 数据说明\n\n200 次右截尾数据，分组交叉验证。\n\n```python\nmodel.fit(X_train, y_train)\n```\n\n| 指标 | 数值 |\n| --- | --- |\n| R² | 0.84 |\n| MAE | 0.12 |\n',
  'outputs/组会汇报提纲.md': '# 组会提纲\n\n- R² 上限\n- 特征子集路由\n',
  'data/MEK_200.csv': 'sample,r2\n1,0.84\n2,0.81\n',
};

interface RecordedCall {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

function allFiles(): { path: string; size: number }[] {
  const files: { path: string; size: number }[] = [];
  for (const [dir, entries] of Object.entries(TREE)) {
    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      files.push({ path: dir === '.' ? entry.name : `${dir}/${entry.name}`, size: entry.size });
    }
  }
  return files;
}

function routeFiles(page: Page, options: { treeError?: boolean; treeGate?: Promise<void>; git?: Partial<GitStatus> } = {}) {
  const calls: RecordedCall[] = [];
  const contents = { ...CONTENTS };
  let treeError = options.treeError ?? false;
  const git: GitStatus = {
    repo: true,
    branch: 'maharness',
    ahead: 2,
    staged: [],
    changes: [
      { path: 'README.md', status: 'M' },
      { path: 'outputs/新稿.md', status: '??' },
    ],
    ...options.git,
  };

  page.route('**/api/workspaces', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: [WORKSPACE, OTHER_WORKSPACE] });
    return route.fulfill({ json: WORKSPACE });
  });
  page.route('**/api/workspaces/switch', (route) => route.fulfill({ json: { ok: true, current: WORKSPACE.path } }));
  page.route('**/api/workspaces/folders', (route) =>
    route.fulfill({ json: { path: WORKSPACE.path, parent: '', folders: [], selectable: true } }),
  );
  page.route('**/api/v2/workspace/permissions', (route) => route.fulfill({ json: { profile: 'standard', revision: 0 } }));

  page.route('**/api/files/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const body = method === 'POST' ? (request.postDataJSON() as Record<string, unknown> | undefined) : undefined;
    calls.push({ method, path: pathname, body });

    if (pathname === '/api/files/tree') {
      if (options.treeGate) await options.treeGate;
      if (treeError) return route.fulfill({ status: 503, json: { error: '无法读取目录' } });
      const path = url.searchParams.get('path') ?? '.';
      return route.fulfill({ json: { path, entries: TREE[path] ?? [] } });
    }
    if (pathname === '/api/files/read') {
      const path = url.searchParams.get('path') ?? '';
      return route.fulfill({ json: { path, text: contents[path] ?? '', encoding: 'utf-8' } });
    }
    if (pathname === '/api/files/write') {
      const path = String(body?.path ?? '');
      contents[path] = String(body?.content ?? '');
      return route.fulfill({ json: { ok: true, path } });
    }
    if (pathname === '/api/files/search') {
      const query = (url.searchParams.get('q') ?? '').toLowerCase();
      const results = allFiles().filter((item) => item.path.toLowerCase().includes(query));
      return route.fulfill({ json: { query, results } });
    }
    if (pathname === '/api/files/open') return route.fulfill({ json: { ok: true, path: body?.path } });
    return route.fallback();
  });

  page.route('**/api/git/**', (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const body = request.method() === 'POST' ? (request.postDataJSON() as Record<string, unknown> | undefined) : undefined;
    calls.push({ method: request.method(), path: pathname, body });
    if (pathname === '/api/git/commit') {
      git.changes = [];
      git.staged = [];
      git.ahead += 1;
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === '/api/git/push') {
      git.ahead = 0;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: git });
  });

  page.route('**/api/materials/**', (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const body = request.method() === 'POST' ? (request.postDataJSON() as Record<string, unknown> | undefined) : undefined;
    calls.push({ method: request.method(), path: pathname, body });
    if (pathname === '/api/materials/register') {
      const path = String(body?.path ?? '报告.docx');
      return route.fulfill({
        json: {
          id: 'mat-docx',
          version: 'v1',
          name: '报告.docx',
          path,
          format: 'docx',
          size: 12345,
          workspace: WORKSPACE.path,
          createdAt: Date.now(),
        },
      });
    }
    if (pathname.endsWith('/preview')) {
      return route.fulfill({
        json: {
          version: 'v1',
          format: 'docx',
          total: 2,
          editable: false,
          warnings: ['脚注：数据来自 200 次右截尾样本'],
          blocks: [
            { id: 'b1', type: 'heading', text: '组会周报', anchor: { version: 'v1', blockId: 'b1', page: 1 } },
            { id: 'b2', type: 'paragraph', text: '本周完成资料阅览台改造。', anchor: { version: 'v1', blockId: 'b2', page: 1 } },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  return {
    calls,
    setTreeError: (next: boolean) => {
      treeError = next;
    },
  };
}

async function openFiles(page: Page) {
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await expect(page.getByTestId('file-viewer')).toBeVisible();
}

async function checkAccessibility(page: Page, selector?: string) {
  await expect
    .poll(() =>
      page
        .locator('[data-sonner-toast][data-removed="false"]')
        .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).opacity === '1')),
    )
    .toBe(true);
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async (scope) => {
    const context = scope ? (document.querySelector(scope) ?? undefined) : document;
    const result = await (
      window as unknown as {
        axe: {
          run(context: Element | Document | undefined): Promise<{
            violations: { id: string; impact: string; nodes: { target: string[] }[] }[];
          }>;
        };
      }
    ).axe.run(context);
    return result.violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }));
  }, selector ?? null);
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('目录抽屉搜索、稿纸预览编辑、未保存保护与资料预览', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await setupTaskPage(page);
  const { calls } = routeFiles(page);
  await openFiles(page);

  const drawer = page.getByTestId('files-drawer');
  await expect(drawer).toContainText('当前工作区');
  await expect(drawer).toContainText('maharness');
  await expect(drawer).toContainText('6 项');
  await expect(page.getByText('选择文件查看内容')).toBeVisible();
  await expect(page.getByText('文本可编辑')).toBeVisible();

  await page.keyboard.press('/');
  const search = page.getByLabel('搜索文件');
  await expect(search).toBeFocused();
  await search.fill('mek');
  await expect(drawer).toContainText('找到 2 个文件');
  await drawer.getByRole('button').filter({ hasText: 'MEK_特征分析.md' }).click();
  await expect(page.getByTestId('file-paper')).toContainText('R²');
  await expect(page.getByTestId('file-viewer')).toContainText('outputs');
  await expect(page.getByTestId('file-viewer')).toContainText('UTF-8');

  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(search).toHaveValue('');
  await drawer.getByRole('button', { name: 'outputs', exact: true }).click();
  await expect(drawer.getByRole('button', { name: '组会汇报提纲.md', exact: true })).toBeVisible();

  await drawer.getByRole('button', { name: 'README.md', exact: true }).click();
  await expect(page.getByTestId('file-paper')).toContainText('文件内容：资料阅览台设计稿。');
  await page.getByRole('button', { name: '复制文件路径' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已复制文件路径' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('README.md');
  await page.getByRole('button', { name: '在资源管理器中打开' }).click();
  expect(calls.find((call) => call.path === '/api/files/open')?.body).toEqual({ path: 'README.md' });

  await page.getByRole('button', { name: '全屏', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: '退出全屏', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出全屏', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const textarea = page.getByRole('textbox', { name: '编辑 README.md' });
  await textarea.fill('# 修改但未保存');
  await expect(page.getByText('未保存').first()).toBeVisible();
  await drawer.getByRole('button', { name: 'notes.md', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的修改？');
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(textarea).toHaveValue('# 修改但未保存');
  await page.getByRole('button', { name: '关闭文件', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page.getByText('选择文件查看内容')).toBeVisible();

  await drawer.getByRole('button', { name: 'README.md', exact: true }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const editAgain = page.getByRole('textbox', { name: '编辑 README.md' });
  await editAgain.fill('# 保存后的内容');
  await editAgain.press('Control+s');
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已保存 README.md' })).toBeVisible();
  expect(calls.find((call) => call.path === '/api/files/write')?.body).toEqual({ path: 'README.md', content: '# 保存后的内容' });
  await expect(page.getByTestId('file-paper')).toContainText('# 保存后的内容');

  await drawer.getByRole('button', { name: '报告.docx', exact: true }).click();
  await expect(page.getByTestId('material-viewer')).toBeVisible();
  await page.getByTestId('material-viewer').getByRole('button', { name: '结构化分块', exact: true }).click();
  await expect(page.getByTestId('material-viewer')).toContainText('本周完成资料阅览台改造。');
  await expect(page.getByTestId('material-viewer')).toContainText('脚注：数据来自 200 次右截尾样本');
  await expect(page.getByTestId('material-viewer')).not.toContainText('报告.docx');
  await expect(page.getByRole('button', { name: '用此文件提问 / 引用选中文字' })).toBeVisible();
  await expect(page.getByTestId('file-viewer')).toContainText('文件版本已记录');
});

test('Git 版本便签展示状态并提交推送，工作区菜单可用', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const { calls } = routeFiles(page);
  await openFiles(page);

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await expect(page.getByRole('tabpanel')).toContainText('maharness');
  await expect(page.getByRole('tabpanel')).toContainText('↑ 2');
  await expect(page.getByRole('tabpanel')).toContainText('2 项改动');
  await expect(page.getByTitle('修改 · README.md')).toBeVisible();
  await expect(page.getByTitle('未跟踪 · outputs/新稿.md')).toBeVisible();

  await page.getByLabel('提交信息').fill('更新资料阅览台');
  await page.getByLabel('提交信息').press('Enter');
  await expect.poll(() => calls.find((call) => call.path === '/api/git/commit')?.body).toEqual({ message: '更新资料阅览台' });
  await expect(page.getByRole('tabpanel')).toContainText('工作区干净');
  await expect(page.getByRole('tabpanel')).toContainText('没有待提交的改动');
  await page.getByRole('button', { name: '推送 3', exact: true }).click();
  await expect.poll(() => calls.find((call) => call.path === '/api/git/push')?.body).toEqual({ confirm: true });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已推送' })).toBeVisible();
  await expect(page.getByRole('button', { name: '推送', exact: true })).toBeDisabled();

  await page.getByRole('button', { name: '切换工作区，maharness' }).click();
  await expect(page.getByRole('option', { name: '论文项目' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '添加工作区' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('目录加载显示骨架，读取失败后刷新可恢复', async ({ page }) => {
  await setupTaskPage(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, setTreeError } = routeFiles(page, { treeError: true, treeGate: gate });
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await expect(page.getByTestId('files-drawer')).toBeVisible();
  await expect(page.getByTestId('file-tree-loading')).toBeVisible();
  release();
  await expect(page.getByText('文件操作失败')).toBeVisible();
  await expect(page.getByText('无法读取目录')).toBeVisible();
  expect(calls.filter((call) => call.path === '/api/files/tree')).toHaveLength(1);
  setTreeError(false);
  await page.getByRole('button', { name: '刷新文件树' }).click();
  await expect(page.getByTestId('files-drawer').getByRole('button', { name: 'README.md', exact: true })).toBeVisible();
  await expect(page.getByText('文件操作失败')).toHaveCount(0);
});

test('响应式、明暗主题与可访问性通过，并保留多视口截图', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  routeFiles(page);
  await openFiles(page);
  await expect(page.getByText('选择文件查看内容')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('files-empty-1440.png') });

  const drawer = page.getByTestId('files-drawer');
  await drawer.getByRole('button', { name: 'outputs', exact: true }).click();
  await drawer.getByRole('button', { name: 'MEK_特征分析.md', exact: true }).click();
  await expect(page.getByTestId('file-paper')).toContainText('R²');
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('files-1440-light.png') });

  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(300);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('files-1440-dark.png') });
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
    document.documentElement.dataset.theme = 'light';
  });
  await page.waitForTimeout(300);

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.getByTestId('files-drawer')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '打开文件目录' })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('files-1024-compact.png') });

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole('button', { name: '打开文件目录' }).click();
  await expect(page.getByRole('dialog')).toContainText('目录抽屉');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'outputs', exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await checkAccessibility(page, '[role="dialog"]');
  await page.screenshot({ path: testInfo.outputPath('files-768-drawer.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await checkAccessibility(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('file-viewer')).toBeVisible();
  const titleBox = await page.getByTestId('file-viewer').getByText('MEK_特征分析.md', { exact: true }).first().boundingBox();
  expect(titleBox?.height ?? 99).toBeLessThan(30);
  expect(titleBox?.width ?? 0).toBeGreaterThan(60);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('files-390.png') });
});
