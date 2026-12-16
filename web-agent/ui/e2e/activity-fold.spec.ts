import { expect, test } from '@playwright/test';
import { frames, mockTaskEvents, sendTask, setupTaskPage } from './run-fixture';

const threeTools = [
  ['start', { traceId: 'fold-trace' }],
  ['tool_start', { id: 't1', name: 'read_file', args: { path: 'README.md' } }],
  ['tool_result', { id: 't1', name: 'read_file', summary: '读取 README.md', ok: true }],
  ['tool_start', { id: 't2', name: 'grep', args: { pattern: 'scripts' } }],
  ['tool_result', { id: 't2', name: 'grep', summary: '找到 2 处', ok: true }],
  ['tool_start', { id: 't3', name: 'glob', args: { pattern: '*.json' } }],
  ['tool_result', { id: 't3', name: 'glob', summary: '找到 package.json', ok: true }],
  ['delta', { text: '多步任务完成。' }],
  ['done', { content: '多步任务完成。', usage: { input: 20, output: 5 }, cost: 0 }],
] as [string, unknown][];

test('三步以上过程默认折叠，摘要可见，最终答复不折叠', async ({ page }) => {
  await setupTaskPage(page);
  await mockTaskEvents(page, (route) => route.fulfill({ body: frames(threeTools) }));
  await sendTask(page, '读取并整理项目信息');
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('多步任务完成。');
  const summary = page.getByTestId('activity-summary');
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(summary).toContainText('工具 3 次');
  await expect(page.getByTestId('tool-step')).toHaveCount(0);
  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('tool-step')).toHaveCount(3);
});

test('工具失败时过程自动展开，失败项仍可见', async ({ page }) => {
  await setupTaskPage(page);
  await mockTaskEvents(page, (route) =>
    route.fulfill({
      body: frames([
        ['start', { traceId: 'fold-failure' }],
        ['tool_start', { id: 't1', name: 'read_file', args: { path: 'README.md' } }],
        ['tool_result', { id: 't1', name: 'read_file', summary: '读取 README.md', ok: true }],
        ['tool_start', { id: 't2', name: 'grep', args: { pattern: 'x' } }],
        ['tool_result', { id: 't2', name: 'grep', summary: '非法正则', ok: false }],
        ['tool_start', { id: 't3', name: 'glob', args: { pattern: '*.ts' } }],
        ['tool_result', { id: 't3', name: 'glob', summary: '找到 3 个文件', ok: true }],
        ['done', { content: '已完成，但有一项失败。', usage: { input: 20, output: 5 }, cost: 0 }],
      ]),
    }),
  );
  await sendTask(page, '容错检查');
  await expect(page.getByTestId('activity-summary')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('tool-step')).toHaveCount(3);
  await expect(page.locator('[data-testid="tool-step"][data-status="error"]')).toBeVisible();
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('已完成，但有一项失败。');
});
