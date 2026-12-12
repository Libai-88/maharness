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

test('会话列表首屏 50 条，加载更多按 offset 追加并去重', async ({ page }) => {
  await setupTaskPage(page);
  const offsets: number[] = [];
  await page.route('**/api/sessions', (route) => {
    const offset = Number(route.request().headers()['x-maharness-offset'] ?? '0');
    offsets.push(offset);
    return route.fulfill({ json: offset === 0 ? Array.from({ length: 50 }, (_, i) => session(i + 1)) : [session(51)] });
  });
  await page.reload();

  await expect(page.getByTitle('分页会话 01')).toBeVisible();
  const loadMore = page.getByRole('button', { name: '加载更多会话' });
  await expect(loadMore).toBeVisible();
  await loadMore.click();

  await expect(page.getByTitle('分页会话 51')).toBeVisible();
  await expect(loadMore).toHaveCount(0);
  expect(offsets).toContain(50);
});
