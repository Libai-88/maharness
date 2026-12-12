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
