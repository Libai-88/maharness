import { expect, test } from '@playwright/test';
import { frames, mockTaskEvents, sendTask, setupTaskPage } from './run-fixture';

const done = (content: string) =>
  frames([
    ['start', { traceId: 'freehand-trace' }],
    ['delta', { text: content }],
    ['done', { content, usage: { input: 10, output: 5 }, cost: 0 }],
  ]);

test('高级设置切到 Freehand 后，新任务带上 harnessProfile', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/workspace/permissions', (route) =>
    route.fulfill({ json: { workspace: 'fixture', profile: 'standard', revision: 0 } }),
  );
  await page.goto('/?view=settings');
  await page.getByRole('tab', { name: '高级', exact: true }).click();

  const toggle = page.getByRole('switch', { name: 'Freehand 实验模式' });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect(page.getByText('Freehand', { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/freehand-setting.png' });

  let body: Record<string, unknown> | undefined;
  await mockTaskEvents(page, (route) => {
    body = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ body: done('Freehand 任务完成。') });
  });
  await page.goto('/');
  await sendTask(page, '用自由模式跑一下');
  await expect.poll(() => body?.harnessProfile).toBe('freehand');
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('Freehand 任务完成。');
});
