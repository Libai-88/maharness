import { expect, test } from '@playwright/test';
import { frames, mockTaskEvents, sendTask, setupTaskPage } from './run-fixture';

const streaming = frames([
  ['start', { traceId: 'queue-trace' }],
  ['delta', { text: '持续执行中' }],
]);

async function startStreaming(page: Parameters<typeof setupTaskPage>[0]) {
  const fixture = await setupTaskPage(page);
  await mockTaskEvents(page, (route) => route.fulfill({ body: streaming }));
  await sendTask(page, '执行长任务');
  await expect(page.getByTestId('run-controls')).toContainText('执行中');
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  return { fixture, input };
}

test('运行中可在输入框排队补充，成功后清空并提示', async ({ page }) => {
  const { fixture, input } = await startStreaming(page);
  await input.fill('同时检查类型边界');
  await expect(page.getByTestId('queue-btn')).toBeEnabled();
  const request = page.waitForRequest((item) => item.url().endsWith('/messages') && item.method() === 'POST');
  await page.getByTestId('queue-btn').click();
  expect((await request).postDataJSON()).toEqual({ message: '同时检查类型边界' });
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('queue-notice')).toContainText('已排队');
  await expect(page.getByTestId('queue-notice')).toContainText('下一次模型调用前送达');
  expect(fixture.creates).toBe(1);
});

test('排队失败保留草稿；斜杠命令与附件不能排队', async ({ page }) => {
  const { input } = await startStreaming(page);
  await input.fill('/help');
  await expect(page.getByTestId('queue-btn')).toBeDisabled();
  await expect(page.getByTestId('queue-hint')).toContainText('斜杠命令需等本轮结束后发送');
  await input.press('Enter');
  await expect(input).toHaveValue('/help');

  await page.route('**/api/v2/runs/*/messages', (route) => route.fulfill({ status: 500, json: { error: '补充失败' } }));
  await input.fill('这段补充不能丢');
  await input.press('Enter');
  await expect(input).toHaveValue('这段补充不能丢');
  await expect(page.getByText('补充失败').first()).toBeVisible();
});

test('停止按钮先打开暂停/取消菜单，暂停走可恢复接口', async ({ page }) => {
  const { input } = await startStreaming(page);
  await page.getByTestId('stop-run-btn').click();
  const menu = page.getByTestId('stop-run-menu');
  await expect(menu).toContainText('执行长任务');
  const pause = page.waitForRequest((item) => item.url().endsWith('/cancel') && item.method() === 'POST');
  await menu.getByRole('button', { name: '暂停任务', exact: true }).click();
  expect((await pause).postDataJSON()).toEqual({ resumable: true });
  await expect(input).toBeEnabled();
});

test('停止菜单可以取消任务并进入终态', async ({ page }) => {
  const { input } = await startStreaming(page);
  await page.getByTestId('stop-run-btn').click();
  const cancel = page.waitForRequest((item) => item.url().endsWith('/cancel') && item.method() === 'POST');
  await page.getByTestId('stop-run-menu').getByRole('button', { name: '取消任务', exact: true }).click();
  await cancel;
  await expect(page.getByTestId('run-controls')).toContainText('已取消');
  await expect(input).toBeEnabled();
});
