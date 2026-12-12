import { expect, test } from '@playwright/test';
import { setupTaskPage } from './run-fixture';

const session = (index: number) => ({
  id: `page-session-${index}`,
  title: `分页会话 ${String(index).padStart(2, '0')}`,
  model: 'e2e-model',
  provider: 'e2e-provider',
  createdAt: index,
  updatedAt: index,
});

const projectSession = (id: string, title: string, workspaceId: string) => ({
  id,
  title,
  model: 'e2e-model',
  provider: 'e2e-provider',
  workspaceId,
  createdAt: 99,
  updatedAt: 99,
});

const pageBody = (sessions: unknown[], extra: Record<string, unknown> = {}) => ({
  sessions,
  total: sessions.length,
  nextCursor: null,
  hasMore: false,
  ...extra,
});

test('会话列表首屏 50 条，加载更多按 cursor 追加并去重', async ({ page }) => {
  await setupTaskPage(page);
  const cursors: string[] = [];
  await page.route('**/api/sessions*', (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') ?? '';
    cursors.push(cursor);
    return route.fulfill({
      json:
        cursor === ''
          ? pageBody(
              Array.from({ length: 50 }, (_, i) => session(i + 1)),
              {
                total: 51,
                nextCursor: 'page-2',
                hasMore: true,
              },
            )
          : pageBody([session(51)]),
    });
  });
  await page.reload();

  await expect(page.getByTitle('分页会话 01')).toBeVisible();
  const loadMore = page.getByRole('button', { name: '加载更多会话' });
  await expect(loadMore).toBeVisible();
  await loadMore.click();

  await expect(page.getByTitle('分页会话 51')).toBeVisible();
  await expect(loadMore).toHaveCount(0);
  expect(cursors).toContain('page-2');
});

test('切换工作区后按 workspaceId 拉取该工作区会话，不受首屏其他项目挤占', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      json: [
        { id: 'p1', name: '项目一', path: 'D:/demo/one', current: true },
        { id: 'p2', name: '项目二', path: 'D:/demo/two' },
      ],
    }),
  );
  const scoped: string[] = [];
  await page.route('**/api/sessions*', (route) => {
    const workspaceId = new URL(route.request().url()).searchParams.get('workspaceId');
    if (workspaceId) scoped.push(workspaceId);
    if (workspaceId === 'p2') return route.fulfill({ json: pageBody([projectSession('s2', '项目二会话', 'p2')]) });
    return route.fulfill({
      json: pageBody(Array.from({ length: 50 }, (_, i) => projectSession(`s1-${i}`, `项目一会话 ${i}`, 'p1'))),
    });
  });
  await page.reload();
  await expect(page.getByTitle('项目一会话 0')).toBeVisible();

  await page.getByLabel('会话工作区').click();
  await page.getByRole('option', { name: '项目二' }).click();

  await expect(page.getByTitle('项目二会话')).toBeVisible();
  await expect(page.getByTitle('项目一会话 0')).toHaveCount(0);
  expect(scoped).toContain('p2');

  await page.getByLabel('会话工作区').click();
  await page.getByRole('option', { name: '全部工作区' }).click();
  await expect(page.getByTitle('项目一会话 0')).toBeVisible();
});

test('点击历史项目会话时补拉该项目分页，不被首屏 50 条截断', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      json: [
        { id: 'p1', name: '项目一', path: 'D:/demo/one' },
        { id: 'p2', name: '项目二', path: 'D:/demo/two' },
      ],
    }),
  );
  const scoped: string[] = [];
  await page.route('**/api/sessions*', (route) => {
    const workspaceId = new URL(route.request().url()).searchParams.get('workspaceId');
    if (workspaceId) scoped.push(workspaceId);
    if (workspaceId === 'p1') {
      return route.fulfill({
        json: pageBody([projectSession('s1a', '项目一历史 A', 'p1'), projectSession('s1b', '项目一历史 B', 'p1')]),
      });
    }
    if (workspaceId === 'p2') return route.fulfill({ json: pageBody([projectSession('s2', '项目二会话', 'p2')]) });
    return route.fulfill({
      json: pageBody([
        { id: 's0', title: '全局会话', model: 'e2e-model', provider: 'e2e-provider', createdAt: 100, updatedAt: 100 },
        projectSession('s1a', '项目一历史 A', 'p1'),
        projectSession('s1b', '项目一历史 B', 'p1'),
        projectSession('s2', '项目二会话', 'p2'),
      ]),
    });
  });
  await page.reload();
  await page.getByTitle('项目一历史 A').click();

  await expect(page.getByTitle('项目一历史 B')).toBeVisible();
  await expect(page.getByTitle('项目二会话')).toHaveCount(0);
  expect(scoped).toContain('p1');
});

test('首屏自动定位项目时按该项目补拉分页', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: [{ id: 'p1', name: '项目一', path: 'D:/demo/one' }] }));
  const scoped: string[] = [];
  await page.route('**/api/sessions*', (route) => {
    const workspaceId = new URL(route.request().url()).searchParams.get('workspaceId');
    if (workspaceId) scoped.push(workspaceId);
    if (workspaceId === 'p1') {
      return route.fulfill({
        json: pageBody([projectSession('s1a', '项目一历史 A', 'p1'), projectSession('s1b', '项目一历史 B', 'p1')]),
      });
    }
    return route.fulfill({ json: pageBody([projectSession('s1a', '项目一历史 A', 'p1')]) });
  });
  await page.reload();

  await expect(page.getByTitle('项目一历史 B')).toBeVisible();
  expect(scoped).toContain('p1');
});

test('快速连续切换工作区，慢的旧响应不会覆盖新项目', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      json: [
        { id: 'p1', name: '项目一', path: 'D:/demo/one', current: true },
        { id: 'p3', name: '项目三', path: 'D:/demo/three' },
        { id: 'p4', name: '项目四', path: 'D:/demo/four' },
      ],
    }),
  );
  await page.route('**/api/sessions*', async (route) => {
    const workspaceId = new URL(route.request().url()).searchParams.get('workspaceId');
    if (workspaceId === 'p3') {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return route.fulfill({ json: pageBody([projectSession('s3', '项目三会话', 'p3')]) });
    }
    if (workspaceId === 'p4') return route.fulfill({ json: pageBody([projectSession('s4', '项目四会话', 'p4')]) });
    return route.fulfill({ json: pageBody([projectSession('s1', '项目一会话', 'p1')]) });
  });
  await page.reload();
  await expect(page.getByTitle('项目一会话')).toBeVisible();

  await page.getByLabel('会话工作区').click();
  await page.getByRole('option', { name: '项目三' }).click();
  await page.getByLabel('会话工作区').click();
  await page.getByRole('option', { name: '项目四' }).click();

  await expect(page.getByTitle('项目四会话')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.getByTitle('项目四会话')).toBeVisible();
  await expect(page.getByTitle('项目三会话')).toHaveCount(0);
});
