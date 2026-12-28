import { expect, test } from '@playwright/test';
import { setupOutlinePage } from './outline-fixture';

test('长会话启用虚拟滚动：DOM 只挂载视口附近行，目录跳转与回底仍可达', async ({ page }) => {
  await setupOutlinePage(page, 50);
  const viewport = page.locator('[data-slot="message-scroller-viewport"]');
  await expect(page.getByTestId('virtual-chat-spacer')).toBeVisible();
  await expect(page.locator('[data-virtualized="true"]')).toHaveCount(1);
  await expect(page.getByTestId('msg-bubble-assistant').last()).toBeVisible();

  const mountedRows = await page.locator('[data-virtual-row]').count();
  expect(mountedRows).toBeLessThan(80);
  await expect(page.locator('[data-message-id="u-1"]')).toHaveCount(0);

  await page.getByTestId('session-outline-trigger').click();
  const popover = page.getByTestId('session-outline-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId('outline-item')).toHaveCount(50);
  await popover.locator('[data-anchor-id="u-1"]').click();

  const firstTurn = page.locator('[data-message-id="u-1"]');
  await expect(firstTurn).toBeInViewport();
  await expect(firstTurn).toHaveAttribute('data-landed', 'true');
  await expect(page.getByTestId('msg-bubble-user').first()).toContainText('第 1 轮目标');
  expect(await page.locator('[data-virtual-row]').count()).toBeLessThan(80);

  await expect(page.getByTestId('scroll-to-end')).toHaveAttribute('data-active', 'true');
  await page.getByTestId('scroll-to-end').click();
  await expect(page.locator('[data-message-id="a-49"]')).toBeInViewport();
  await expect(page.getByTestId('scroll-to-end')).toHaveAttribute('data-active', 'false');
  expect(await page.locator('[data-virtual-row]').count()).toBeLessThan(80);

  await page.getByTestId('session-outline-trigger').click();
  await popover.locator('[data-anchor-id="u-1"]').click();
  await expect(firstTurn).toBeInViewport();
  await expect(firstTurn).toHaveAttribute('data-landed', 'true');
  await expect(page.getByTestId('session-outline-trigger')).toBeVisible();
  expect(await viewport.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(0);
});
