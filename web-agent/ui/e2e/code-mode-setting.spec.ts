import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test('Code-Mode 设置开关连真实后端读写持久化且默认关闭', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '对话与上下文', exact: true }).click();

  const details = page.getByTestId('context-advanced-params');
  await expect(details).toBeVisible();
  await details.locator('summary').click();
  const sw = page.getByTestId('code-mode-enabled-switch');
  await expect(sw).toBeVisible();

  // 默认 false：后端 /api/config 返回 agent.codeModeEnabled === false
  await expect.poll(async () => (await (await request.get('/api/config')).json()).agent.codeModeEnabled).toBe(false);
  await expect(sw).toHaveAttribute('aria-checked', 'false');

  // 开启 → 真实落盘 codeMode.enabled = true
  await sw.click();
  await expect.poll(async () => (await (await request.get('/api/config')).json()).agent.codeModeEnabled).toBe(true);
  await expect(sw).toHaveAttribute('aria-checked', 'true');

  const outDir = process.env.MH_SCREENSHOT_DIR || 'D:\\Temp\\mh-wave62-screenshots';
  mkdirSync(outDir, { recursive: true });
  await details.locator('summary').scrollIntoViewIfNeeded();
  await expect(sw).toHaveAttribute('data-state', 'checked');
  // 仅等待开关滑块 150ms CSS 过渡播完以保证截图画面处于真实开启态（功能断言均基于 aria/data 状态与后端值）
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(outDir, 'code-mode-setting-on.png'), fullPage: false });

  // 恢复关闭（零注入默认态）并复核
  await sw.click();
  await expect.poll(async () => (await (await request.get('/api/config')).json()).agent.codeModeEnabled).toBe(false);
  await expect(sw).toHaveAttribute('aria-checked', 'false');
});
