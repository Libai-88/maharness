import { expect, test } from '@playwright/test';
import { setupTaskPage } from './run-fixture';

test('长会话可从顶部加载更早消息，游标由服务端返回', async ({ page }) => {
  await setupTaskPage(page);
  const calls: string[] = [];
  await page.route('**/api/sessions/task-session/messages*', (route) => {
    const url = new URL(route.request().url());
    calls.push(url.search);
    const before = url.searchParams.get('before');
    if (!before) {
      return route.fulfill({
        json: {
          messages: [
            { id: 'recent-1', sessionId: 'task-session', role: 'user', content: '最近的问题', createdAt: 2 },
            { id: 'recent-2', sessionId: 'task-session', role: 'assistant', content: '最近的回答', createdAt: 3 },
          ],
          hasMore: true,
          nextCursor: 'cursor-1',
          totalCost: 0,
        },
      });
    }
    expect(before).toBe('cursor-1');
    return route.fulfill({
      json: {
        messages: [
          { id: 'early-1', sessionId: 'task-session', role: 'user', content: '更早的问题', createdAt: 0 },
          { id: 'early-2', sessionId: 'task-session', role: 'assistant', content: '更早的回答', createdAt: 1 },
        ],
        hasMore: false,
        nextCursor: null,
        totalCost: 0,
      },
    });
  });

  await page.reload();
  await expect(page.getByPlaceholder(/跟 maharness 说点什么/)).toBeEnabled();
  await expect(page.getByText('最近的问题')).toBeVisible();
  await expect(page.getByRole('button', { name: '加载更早消息' })).toBeVisible();
  expect(calls[0]).toContain('limit=200');

  await page.getByRole('button', { name: '加载更早消息' }).click();
  await expect(page.getByText('更早的问题')).toBeVisible();
  await expect(page.getByText('更早的回答')).toBeVisible();
  await expect(page.getByRole('button', { name: '加载更早消息' })).toHaveCount(0);
  expect(calls.some((search) => search.includes('before=cursor-1'))).toBe(true);
});
