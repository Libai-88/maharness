import { expect, test } from '@playwright/test';
import { setupTaskPage } from './run-fixture';

const hit = {
  sessionId: 'task-session',
  messageId: 'm-search',
  kind: 'message',
  snippet: '这里讨论分页方案',
  score: -1,
  session: {
    id: 'task-session',
    title: '任务测试',
    model: 'e2e-model',
    provider: 'e2e-provider',
    createdAt: 0,
    updatedAt: 0,
  },
};

test('侧栏会话搜索两字起查，结果可点击并清空', async ({ page }) => {
  await setupTaskPage(page);
  const queries: string[] = [];
  await page.route('**/api/sessions/search*', (route) => {
    queries.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { query: '分页', results: [hit] } });
  });
  const input = page.getByLabel('搜索会话内容');
  await input.fill('分');
  await page.waitForTimeout(350);
  expect(queries).toHaveLength(0);

  await input.fill('分页');
  const option = page.getByRole('option', { name: /任务测试/ });
  await expect(option).toBeVisible();
  expect(queries[0]).toContain('q=%E5%88%86%E9%A1%B5');
  await expect(page.getByText('这里讨论分页方案')).toBeVisible();

  await option.click();
  await expect(input).toHaveValue('');
  await expect(option).toHaveCount(0);
});

test('搜索结果落到首屏外会话时保留标题/摘要/项目，并定位命中消息', async ({ page }) => {
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({ json: [{ id: 'p-old', name: '旧项目', path: 'D:/demo/old', current: false }] }),
  );
  await setupTaskPage(page);
  const oldSession = {
    id: 'old-session',
    title: '旧项目会话',
    model: 'e2e-model',
    provider: 'e2e-provider',
    workspace: 'D:/demo/old',
    workspaceId: 'p-old',
    archived: 0,
    pinned: 0,
    planPending: 0,
    createdAt: 1,
    updatedAt: 2,
    lastMsg: '旧项目里的分页记录',
    lastRole: 'user' as const,
  };
  await page.route('**/api/sessions/search*', (route) =>
    route.fulfill({
      json: {
        query: '分页',
        results: [
          {
            sessionId: oldSession.id,
            messageId: 'm-old',
            kind: 'message',
            snippet: '旧项目里的分页记录',
            score: -1,
            session: oldSession,
          },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/old-session/messages*', (route) =>
    route.fulfill({
      json: [{ id: 'm-old', sessionId: oldSession.id, role: 'user', content: '旧项目里的分页记录', createdAt: 1 }],
    }),
  );

  const input = page.getByLabel('搜索会话内容');
  await input.fill('分页');
  await page.getByRole('option', { name: /旧项目会话/ }).click();

  await expect(page.locator('header')).toContainText('旧项目会话');
  await expect(page.locator('header')).toContainText('旧项目');
  // 目录脊用 data-current 标记当前会话（避开旧 menu-button 的金色渐变规则）
  await expect(page.locator('button[title="旧项目会话"][data-current="true"]')).toBeVisible();
  await expect(page.locator('[data-message-id="m-old"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="m-old"]')).toHaveAttribute('data-landed', 'true');
});

test('搜索默认跟随当前项目，可切到全部项目并标记归档结果', async ({ page }) => {
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      json: [
        { id: 'p-old', name: '旧项目', path: 'D:/demo/old', current: true },
        { id: 'p-other', name: '另一个项目', path: 'D:/demo/other', current: false },
      ],
    }),
  );
  await setupTaskPage(page, 'normal', { workspace: 'D:/demo/old', workspaceId: 'p-old' });
  const archivedHit = {
    sessionId: 'old-session',
    messageId: 'm-old',
    kind: 'message',
    snippet: '旧项目里的分页记录',
    score: -1,
    session: {
      id: 'old-session',
      title: '旧项目会话',
      model: 'e2e-model',
      provider: 'e2e-provider',
      workspace: 'D:/demo/old',
      workspaceId: 'p-old',
      archived: 1,
      pinned: 0,
      planPending: 0,
      createdAt: 1,
      updatedAt: 2,
      lastMsg: '旧项目里的分页记录',
      lastRole: 'user',
    },
  };
  const otherHit = {
    ...archivedHit,
    sessionId: 'other-session',
    messageId: 'm-other',
    snippet: '另一个项目的分页记录',
    session: {
      ...archivedHit.session,
      id: 'other-session',
      title: '另一个项目会话',
      workspace: 'D:/demo/other',
      workspaceId: 'p-other',
      archived: 0,
    },
  };
  const requests: URLSearchParams[] = [];
  await page.route('**/api/sessions/search*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    const scoped = params.get('workspaceId') === 'p-old';
    return route.fulfill({ json: { query: '分页', results: scoped ? [archivedHit] : [archivedHit, otherHit] } });
  });

  const input = page.getByLabel('搜索会话内容');
  await input.fill('分页');
  const archivedOption = page.getByRole('option', { name: /旧项目会话/ });
  await expect(archivedOption).toBeVisible();
  await expect(page.getByRole('option', { name: /另一个项目会话/ })).toHaveCount(0);
  expect(requests[0]?.get('workspaceId')).toBe('p-old');
  expect(requests[0]?.get('includeArchived')).toBe('1');
  await expect(archivedOption.getByText('归档', { exact: true })).toBeVisible();
  await expect(archivedOption.getByText('旧项目', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '搜索全部项目' }).click();
  await expect(page.getByRole('option', { name: /另一个项目会话/ })).toBeVisible();
  expect(requests.at(-1)?.get('workspaceId')).toBeNull();
  await expect(page.getByRole('button', { name: '只搜当前项目' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('option', { name: /另一个项目会话/ }).getByText('另一个项目', { exact: true })).toBeVisible();
});

test('搜索结果支持方向键、Enter 和 Tab 保持展开', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/sessions/search*', (route) => route.fulfill({ json: { query: '分页', results: [hit] } }));
  const input = page.getByLabel('搜索会话内容');
  await input.fill('分页');
  const option = page.getByRole('option', { name: /任务测试/ });
  await expect(option).toBeVisible();

  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  await expect(option).toBeVisible();

  await input.focus();
  await page.keyboard.press('ArrowDown');
  await expect(option).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('');
  await expect(option).toHaveCount(0);
});

test('Escape 关闭搜索结果', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/sessions/search*', (route) => route.fulfill({ json: { query: '分页', results: [hit] } }));
  const input = page.getByLabel('搜索会话内容');
  await input.fill('分页');
  await expect(page.getByRole('option', { name: /任务测试/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(input).toHaveValue('');
});
