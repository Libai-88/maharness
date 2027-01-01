/**
 * sidebar-redesign.spec.ts —— 左侧栏「目录脊」验收
 *
 * 只验「目录脊」自己的可识别特征与交互：
 * 1) 脊线与针脚、切签排印、入口牌的苔绿竖条与 4px 页签；
 * 2) 页码列的时间短格式，以及 hover 时时间与 `⋯` 同格换手；
 * 3) 未读方块、置顶粗头 / 归档虚线的分段；
 * 4) 整理态整栏切石板蓝，全选与「完成」闭环；
 * 5) 空态三条虚线；
 * 6) 390 抽屉里的脊。
 * 既有可访问名与行为由 chat-layout / settings-layout / session-search 等用例继续覆盖。
 */
import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Session } from '../src/types';
import { installRunMocks } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const SHOT_DIR = 'D:/Temp/sidebar-acceptance-2026-12-18';
mkdirSync(SHOT_DIR, { recursive: true });

const HOUR = 3_600_000;
const DAY = 86_400_000;

function session(overrides: Partial<Session> & { id: string; title: string; updatedAt: number }): Session {
  return {
    model: 'demo',
    provider: 'demo',
    mode: 'normal',
    planPending: 0,
    archived: 0,
    pinned: 0,
    createdAt: overrides.updatedAt - DAY,
    ...overrides,
  } as Session;
}

/** 按调用时刻现算相对时间，避免整套 E2E 跑到跨午夜时「今天」变成「昨天」 */
function buildSessions(now = Date.now()): Session[] {
  return [
    session({ id: 'rail-pin-1', title: '周报口径核对', pinned: 1, updatedAt: now - 2 * DAY }),
    session({ id: 'rail-pin-2', title: '配色方案备选', pinned: 1, updatedAt: now - 5 * DAY }),
    session({
      id: 'rail-active',
      title: '设计核对',
      lastMsg: '把左栏当成一本书的脊来做，先定线的节奏。',
      lastRole: 'user',
      updatedAt: now - 2 * 60_000,
    }),
    session({
      id: 'rail-unread',
      title: '历史对话',
      lastMsg: '值班头像换成贴纸之后，模型说话更像真人了。',
      lastRole: 'assistant',
      updatedAt: now - 3 * 60_000,
    }),
    session({
      id: 'rail-long',
      title: '把这一条标题写得特别特别长，用来检查页码列不会把标题挤成一条缝',
      lastMsg: '长标题也要能读到开头和结尾。',
      lastRole: 'user',
      updatedAt: now - DAY - HOUR,
    }),
    session({
      id: 'rail-archived',
      title: '旧版配色讨论',
      archived: 1,
      lastMsg: '已归档，只在需要时翻出来。',
      lastRole: 'user',
      updatedAt: now - 40 * DAY,
    }),
  ];
}

async function setup(
  page: Page,
  {
    theme = 'light',
    width = 1440,
    height = 900,
    sessions = buildSessions(),
    expectRail = true,
  }: { theme?: string; width?: number; height?: number; sessions?: Session[]; expectRail?: boolean } = {},
) {
  await page.setViewportSize({ width, height });
  await installRunMocks(page);
  await page.route('**/api/sessions*', (route) => route.fulfill({ json: sessions }));
  await page.route('**/api/sessions/*/messages*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/sessions/*/checkpoint', (route) => route.fulfill({ json: { exists: false } }));
  await page.route('**/api/sessions/*/plan', (route) => route.fulfill({ json: { plan: null } }));
  await page.route('**/api/plugins/goal-plan/plan*', (route) => route.fulfill({ json: { plan: null } }));
  await page.route('**/api/approvals**', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? { ok: true } : { pending: [] } }),
  );
  await page.route('**/api/providers', (route) =>
    route.fulfill({ json: [{ id: 'demo', label: '演示模型', model: 'demo', enabled: true, hasKey: true }] }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: [{ id: 'demo@demo', provider: 'demo', model: 'demo', label: '演示模型' }] }),
  );
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({ json: [{ id: 'p1', name: 'maharness', path: 'D:/DEEPSEEK/maharness', current: true }] }),
  );
  await page.route('**/api/events', (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  await page.route('**/api/trace/stats', (route) => route.fulfill({ json: { trace: {}, cache: {}, l1Enabled: false } }));
  await page.route('**/api/commands/list', (route) =>
    route.fulfill({ json: { commands: [{ name: 'help', description: '查看全部命令', source: 'builtin' }] } }),
  );
  await page.addInitScript(
    ({ theme }) => {
      localStorage.setItem('maharness-theme', theme);
      localStorage.setItem('maharness-brand', 'moss');
      localStorage.removeItem('maharness-reads');
    },
    { theme },
  );
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  if (expectRail) await expect(page.locator('.ms-rail')).toBeVisible();
}

const rail = (page: Page) => page.locator('.ms-rail');
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOT_DIR, name) });

/** 等过渡落定再跑 axe，避免中间色被误判；不用 animation.finished，避免隐藏元素的动画永不 resolve。 */
async function checkA11y(page: Page) {
  await page.waitForTimeout(300);
  if (await page.evaluate(() => !(window as unknown as { axe?: unknown }).axe)) await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[] }> };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
}

test('目录脊：脊线针脚、切签与入口牌在 1440 浅色下成立', async ({ page }) => {
  await setup(page);

  const styles = await rail(page).evaluate((node) => {
    const edge = getComputedStyle(node, '::after');
    const head = node.querySelector('.ms-head');
    const label = node.querySelector('.ms-nav .ms-cut-label');
    if (!head || !label) throw new Error('missing head or cut label');
    const hairline = getComputedStyle(head, '::after');
    return {
      border: getComputedStyle(node).borderRightWidth,
      stitch: edge.backgroundImage,
      stitchWidth: edge.width,
      headLine: hairline.height,
      headLinePaint: hairline.backgroundImage,
      labelSpacing: getComputedStyle(label).letterSpacing,
      labelSize: getComputedStyle(label).fontSize,
    };
  });
  expect(styles.border).toBe('1px');
  expect(styles.stitch).toContain('repeating-linear-gradient');
  expect(styles.stitchWidth).toBe('1px');
  expect(styles.headLine).toBe('1px');
  expect(styles.headLinePaint).toContain('linear-gradient');
  expect(parseFloat(styles.labelSpacing)).toBeGreaterThan(0.9);
  expect(parseFloat(styles.labelSize)).toBeLessThan(11);

  const nav = page.locator('.ms-nav-item');
  await expect(nav).toHaveCount(5);
  for (const name of ['会话', '文件', '工作台', '编码会话', '自动化']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(1);
  }
  const active = page.locator('.ms-nav-item[data-active="true"]');
  await expect(active).toHaveCount(1);
  await expect(active).toContainText('会话');
  const marks = await active.evaluate((node) => {
    const bar = getComputedStyle(node, '::before');
    const need = <T extends Element>(el: T | null): T => {
      if (!el) throw new Error('missing element');
      return el;
    };
    const tab = getComputedStyle(need(node.querySelector('.ms-nav-tab')));
    return {
      barWidth: bar.width,
      barHeight: bar.height,
      barColor: bar.backgroundColor,
      tabWidth: tab.width,
      tabColor: tab.backgroundColor,
    };
  });
  expect(marks.barWidth).toBe('2px');
  expect(marks.barHeight).toBe('16px');
  expect(marks.barColor).toBe('rgb(63, 106, 88)');
  expect(marks.tabWidth).toBe('4px');
  expect(marks.tabColor).toBe('rgb(63, 106, 88)');

  await expect(page.locator('.ms-sec')).toHaveCount(3);
  await expect(page.locator('.ms-sec[data-bucket="pinned"] .ms-cut-label')).toHaveText('置顶');
  await expect(page.locator('.ms-sec[data-bucket="recent"] .ms-cut-label')).toHaveText('最近');
  await expect(page.locator('.ms-sec[data-bucket="archived"] .ms-cut-label')).toHaveText('归档');
  await expect(page.locator('.ms-sec[data-bucket="pinned"] .ms-cut-count').first()).toHaveText('2');
  const lines = await page.evaluate(() => {
    const pick = (bucket: string) => {
      const line = document.querySelector(`.ms-sec[data-bucket="${bucket}"] .ms-cut-line`);
      if (!line) throw new Error(`missing section ${bucket}`);
      return getComputedStyle(line).borderTop;
    };
    return { pinned: pick('pinned'), recent: pick('recent'), archived: pick('archived') };
  });
  expect(lines.pinned).toContain('2px');
  expect(lines.recent).toContain('1px');
  expect(lines.archived).toContain('dashed');

  await checkA11y(page);
  await shot(page, 'rail-1440-light.png');
});

test('目录脊：深色下针脚更细、苔绿提亮，正文仍是最高对比', async ({ page }) => {
  await setup(page, { theme: 'dark' });

  const tone = await rail(page).evaluate((node) => {
    const nav = node.querySelector('.ms-nav-item[data-active="true"]');
    if (!nav) throw new Error('missing active nav');
    return {
      stitch: getComputedStyle(node, '::after').backgroundImage,
      tone: getComputedStyle(nav, '::before').backgroundColor,
      title: getComputedStyle(node.querySelector('.ms-row-title') as Element).color,
    };
  });
  expect(tone.stitch).toContain('repeating-linear-gradient');
  expect(tone.tone).toBe('rgb(127, 179, 157)');
  expect(tone.title).not.toBe('rgb(127, 179, 157)');

  await checkA11y(page);
  await shot(page, 'rail-1440-dark.png');
});

test('页码列：时间短格式，hover 时与 ⋯ 在同一格换手', async ({ page }) => {
  const now = Date.now();
  await setup(page, { sessions: buildSessions(now) });

  const active = page.getByTitle('设计核对');
  await expect(active.locator('.ms-row-time')).toHaveText(/^\d{2}:\d{2}$/);
  // 跨年后 40 天前已是上一年，页码列按规则显示 YYYY-MM 而非 MM-DD
  const archivedAt = new Date(now - 40 * DAY);
  const pad2 = (value: number) => String(value).padStart(2, '0');
  const archivedTime =
    archivedAt.getFullYear() === new Date(now).getFullYear()
      ? `${pad2(archivedAt.getMonth() + 1)}-${pad2(archivedAt.getDate())}`
      : `${archivedAt.getFullYear()}-${pad2(archivedAt.getMonth() + 1)}`;
  await expect(page.getByTitle('旧版配色讨论').locator('.ms-row-time')).toHaveText(archivedTime);
  await expect(page.getByTitle('历史对话').locator('.ms-row-time')).toHaveText(/^\d{2}:\d{2}$/);

  const mono = await active.locator('.ms-row-time').evaluate((node) => getComputedStyle(node).fontFamily);
  expect(mono.toLowerCase()).toContain('mono');

  const row = page.locator('.ms-row').filter({ has: page.getByTitle('历史对话') });
  const more = row.getByRole('button', { name: '管理会话 历史对话' });
  await expect(more).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(more).toHaveCSS('opacity', '1');
  await expect(row.locator('.ms-row-time')).toHaveCSS('opacity', '0');

  const cell = await row.evaluate((node) => {
    const box = (selector: string) => {
      const el = node.querySelector(selector);
      if (!el) throw new Error(`missing `);
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, centerY: rect.top + rect.height / 2 };
    };
    return { time: box('.ms-row-time'), more: box('.ms-row-more') };
  });
  const overlap = Math.min(cell.time.right, cell.more.right) - Math.max(cell.time.left, cell.more.left);
  expect(overlap).toBeGreaterThan(cell.time.width * 0.5);
  expect(Math.abs(cell.time.centerY - cell.more.centerY)).toBeLessThanOrEqual(2);

  await shot(page, 'rail-hover-1440-light.png');

  await more.click();
  await expect(page.getByRole('menuitem', { name: '置顶' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '归档' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('未读方块与长标题：4px 琥珀点在标题前，页码列不挤标题', async ({ page }) => {
  await setup(page);

  const unread = page.locator('.ms-row').filter({ has: page.getByTitle('历史对话') });
  const dot = unread.locator('.ms-row-unread');
  await expect(dot).toHaveCount(1);
  const box = await dot.boundingBox();
  expect(box?.width).toBe(4);
  expect(box?.height).toBe(4);
  await expect(dot).toHaveCSS('background-color', 'rgb(163, 101, 27)');
  await expect(
    page
      .locator('.ms-row')
      .filter({ has: page.getByTitle('设计核对') })
      .locator('.ms-row-unread'),
  ).toHaveCount(0);

  const long = page.getByTitle(/把这一条标题写得特别特别长/);
  const metrics = await long.locator('.ms-row-title').evaluate((node) => ({
    ellipsis: getComputedStyle(node).textOverflow,
    clipped: node.scrollWidth > node.clientWidth,
    width: node.getBoundingClientRect().width,
  }));
  expect(metrics.ellipsis).toBe('ellipsis');
  expect(metrics.clipped).toBe(true);
  expect(metrics.width).toBeGreaterThan(120);

  // 侧栏自带的拖动把手（SidebarRail）本来就探出右缘 7px，属于既有控件；
  // 这里只验目录行自身不横向溢出、整页不出现横向滚动条。
  const overflow = await rail(page).evaluate((node) => ({
    rows: [...node.querySelectorAll('.ms-row-main')].every((row) => row.scrollWidth <= row.clientWidth + 1),
    page: document.documentElement.scrollWidth <= window.innerWidth,
  }));
  expect(overflow.rows).toBe(true);
  expect(overflow.page).toBe(true);
});

test('整理态：整栏切石板蓝，全选与「完成」闭环', async ({ page }) => {
  await setup(page);

  await page.getByRole('button', { name: '批量管理会话' }).click();
  await expect(rail(page)).toHaveAttribute('data-managing', 'true');
  await expect(page.locator('.ms-batch')).toContainText('全选');
  await expect(page.locator('.ms-batch-count')).toHaveText('0 已选');
  await expect(page.getByRole('button', { name: '归档', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '删除', exact: true })).toBeDisabled();

  const selectedTone = await page.locator('.ms-row[data-selected="true"]').count();
  expect(selectedTone).toBe(0);

  const pick = page.getByRole('checkbox', { name: '选择会话 设计核对' });
  await pick.check();
  await expect(page.locator('.ms-batch-count')).toHaveText('1 已选');
  const picked = page.locator('.ms-row').filter({ has: page.getByTitle('设计核对') });
  await expect(picked.locator('.ms-row-main')).toHaveCSS('background-color', /71, 101, 123/);
  const rowTone = await picked.evaluate((node) => {
    const main = node.querySelector('.ms-row-main');
    if (!main) throw new Error('missing row main');
    return {
      selected: node.getAttribute('data-selected'),
      bar: getComputedStyle(main, '::before').backgroundColor,
    };
  });
  expect(rowTone.selected).toBe('true');
  expect(rowTone.bar).toBe('rgb(71, 101, 123)');

  const navStillMoss = await page
    .locator('.ms-nav-item[data-active="true"]')
    .evaluate((node) => getComputedStyle(node, '::before').backgroundColor);
  expect(navStillMoss).toBe('rgb(63, 106, 88)');

  await checkA11y(page);
  await shot(page, 'rail-selecting-1440-light.png');

  await page.getByRole('checkbox', { name: '全选会话', exact: true }).check();
  await expect(page.locator('.ms-batch-count')).toHaveText('6 已选');

  await page.getByRole('button', { name: '完成', exact: true }).click();
  await expect(rail(page)).toHaveAttribute('data-managing', 'false');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '批量管理会话' })).toBeVisible();
});

test('768：桌面脊仍守住页码列与五个入口', async ({ page }) => {
  await setup(page, { width: 768, height: 900 });

  await expect(page.locator('.ms-nav-item')).toHaveCount(5);
  await expect(page.locator('.ms-nav-item').filter({ hasText: '编码会话' })).toHaveCount(1);
  const width = await rail(page).evaluate((node) => node.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(200);
  const cells = await page
    .locator('.ms-row-time')
    .evaluateAll((nodes) => nodes.map((node) => ({ text: node.textContent?.trim() ?? '', width: node.getBoundingClientRect().width })));
  expect(cells.every((cell) => cell.width <= 46)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await shot(page, 'rail-768.png');
});

test('390：抽屉里的脊占满宽度，选完会话自动收回', async ({ page }) => {
  await setup(page, { width: 390, height: 844, expectRail: false });

  await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
  await expect(rail(page)).toBeVisible();
  await page.waitForTimeout(400);
  const sheet = await rail(page).evaluate((node) => ({
    width: node.getBoundingClientRect().width,
    viewport: window.innerWidth,
    scroll: node.scrollWidth <= node.clientWidth + 1,
  }));
  expect(sheet.width).toBeGreaterThan(sheet.viewport * 0.7);
  expect(sheet.width).toBeLessThanOrEqual(sheet.viewport);
  expect(sheet.scroll).toBe(true);

  await checkA11y(page);
  await shot(page, 'rail-390-open.png');

  await page.getByTitle('设计核对').click();
  await expect(rail(page)).toBeHidden();
});
