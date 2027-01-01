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

test('600 条消息连续向上加载三页，锚点不跳且无重复气泡', async ({ page }) => {
  await setupTaskPage(page);
  const messages = Array.from({ length: 600 }, (_, index) => ({
    id: `long-${index}`,
    sessionId: 'task-session',
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `消息 ${index}`,
    createdAt: index,
  }));
  const calls: string[] = [];
  await page.route('**/api/sessions/task-session/messages*', (route) => {
    const url = new URL(route.request().url());
    calls.push(url.search);
    const limit = Number(url.searchParams.get('limit') ?? 200);
    const before = url.searchParams.get('before');
    const end = before ? Number(before.replace('cursor-', '')) : messages.length;
    const start = Math.max(0, end - limit);
    return route.fulfill({
      json: {
        messages: messages.slice(start, end),
        hasMore: start > 0,
        nextCursor: start > 0 ? `cursor-${start}` : null,
        totalCost: 0,
      },
    });
  });

  await page.reload();
  await expect(page.getByText('消息 599', { exact: true })).toBeVisible();
  const loadEarlier = page.getByRole('button', { name: '加载更早消息' });
  await expect(loadEarlier).toBeVisible();
  expect(calls[0]).toContain('limit=200');

  const anchor = page.getByText('消息 400', { exact: true });
  await loadEarlier.scrollIntoViewIfNeeded();
  const before = await anchor.boundingBox();
  expect(before).not.toBeNull();

  await loadEarlier.click();
  await expect(page.getByText('消息 399', { exact: true })).toBeVisible();
  const after = await anchor.boundingBox();
  expect(after).not.toBeNull();
  await expect(Math.abs(after!.y - before!.y)).toBeLessThan(120);
  expect(await page.locator('[data-virtual-row]').count()).toBeLessThan(80);

  await page.getByRole('button', { name: '加载更早消息' }).click();
  // 加载期间按钮名会变成「加载中…」，不能只等旧名字消失，否则可能在新页数据落库前就滚动
  await expect.poll(() => calls.length).toBe(3);
  await expect(page.getByRole('button', { name: '加载中…' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '加载更早消息' })).toHaveCount(0);

  expect(calls).toHaveLength(3);
  expect(calls[1]).toContain('before=cursor-400');
  expect(calls[2]).toContain('before=cursor-200');

  await page.locator('[data-slot="message-scroller-viewport"]').evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(page.getByText('消息 0', { exact: true })).toBeVisible();
  await expect(page.getByText('消息 599', { exact: true })).toHaveCount(0);
  expect(await page.locator('[data-virtual-row]').count()).toBeLessThan(80);
  await expect(page.getByTestId('msg-bubble-user')).not.toHaveCount(300);
  await expect(page.getByTestId('msg-bubble-assistant')).not.toHaveCount(300);
});
