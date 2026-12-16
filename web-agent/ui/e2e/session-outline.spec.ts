import { expect, test } from '@playwright/test';
import { setupOutlinePage } from './outline-fixture';

test('桌面会话目录：按用户目标列出轮次、超过 12 轮可筛选并高亮当前轮', async ({ page }) => {
  await setupOutlinePage(page, 14);
  const trigger = page.getByTestId('session-outline-trigger');
  await trigger.click();
  const popover = page.getByTestId('session-outline-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId('outline-item')).toHaveCount(14);
  const search = popover.getByRole('textbox', { name: '筛选会话目录' });
  await expect(search).toBeVisible();
  await search.fill('第 12 轮目标');
  await expect(popover.getByTestId('outline-item')).toHaveCount(1);
  await expect(popover.getByTestId('outline-item')).toContainText('第 12 轮目标');
  await search.fill('');
  await popover.locator('[data-anchor-id="u-2"]').click();
  await expect(popover).toHaveCount(0);
  const target = page.locator('[data-message-id="u-2"]');
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('data-landed', 'true');
  await trigger.click();
  await expect(popover.locator('[data-anchor-id="u-2"]')).toHaveAttribute('data-active', 'true');
});

test('不足 12 轮不显示筛选框，Alt+↓ / Alt+↑ 顺序跳转相邻提问', async ({ page }) => {
  await setupOutlinePage(page, 8);
  const trigger = page.getByTestId('session-outline-trigger');
  await trigger.click();
  const popover = page.getByTestId('session-outline-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('textbox', { name: '筛选会话目录' })).toHaveCount(0);
  await popover.locator('[data-anchor-id="u-2"]').click();
  await expect(page.locator('[data-message-id="u-2"]')).toHaveAttribute('data-landed', 'true');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('[data-message-id="u-3"]')).toHaveAttribute('data-landed', 'true');
  await expect(page.locator('[data-message-id="u-3"]')).toBeInViewport();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('[data-message-id="u-2"]')).toHaveAttribute('data-landed', 'true');
  await expect(page.locator('[data-message-id="u-3"]')).not.toHaveAttribute('data-landed', 'true');
});

test('窄屏会话目录以右侧抽屉展示并可跳转关闭', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupOutlinePage(page, 14);
  await page.getByTestId('session-outline-trigger').click();
  const sheet = page.getByTestId('session-outline-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('outline-item')).toHaveCount(14);
  await sheet.getByRole('textbox', { name: '筛选会话目录' }).fill('第 5 轮目标');
  await sheet.getByTestId('outline-item').click();
  await expect(sheet).toHaveCount(0);
  const target = page.locator('[data-message-id="u-4"]');
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('data-landed', 'true');
});
