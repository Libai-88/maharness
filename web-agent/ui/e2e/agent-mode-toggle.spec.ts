import { expect, test } from '@playwright/test';
import { frames, mockTaskEvents, sendTask, setupTaskPage } from './run-fixture';

const done = (content: string) =>
  frames([
    ['start', { traceId: 'agent-mode-trace' }],
    ['delta', { text: content }],
    ['done', { content, usage: { input: 10, output: 5 }, cost: 0 }],
  ]);

test('输入框切到极简后，新任务带上 agentMode=minimal', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v2/workspace/permissions', (route) =>
    route.fulfill({ json: { workspace: 'fixture', profile: 'standard', revision: 0 } }),
  );
  await page.goto('/');

  await page.getByRole('button', { name: /切换 Agent 模式，当前标准/ }).click();
  await page.getByRole('button', { name: '极简', exact: true }).click();
  await expect(page.getByRole('button', { name: /切换 Agent 模式，当前极简/ })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/agent-mode-setting.png' });

  let body: Record<string, unknown> | undefined;
  await mockTaskEvents(page, (route) => {
    body = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ body: done('极简任务完成。') });
  });
  await sendTask(page, '用极简模式跑一下');
  await expect.poll(() => body?.agentMode).toBe('minimal');
  // 兼容字段仍随请求发送，保证旧服务端能识别；agentMode 是权威字段。
  expect(body?.harnessProfile).toBe('freehand');
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('极简任务完成。');
});
