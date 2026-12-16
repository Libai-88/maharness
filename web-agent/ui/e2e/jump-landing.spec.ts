import { expect, test } from '@playwright/test';
import { setupOutlinePage } from './outline-fixture';

async function clickOutline(page: import('@playwright/test').Page, anchorId: string) {
  await page.getByTestId('session-outline-trigger').click();
  await page.getByTestId('session-outline-popover').locator(`[data-anchor-id="${anchorId}"]`).click();
}

async function shiftLayoutAboveTarget(page: import('@playwright/test').Page, delayMs = 120) {
  await page.evaluate((delay) => {
    window.setTimeout(() => {
      const viewport = document.querySelector('[data-slot="message-scroller-viewport"]') as HTMLElement | null;
      const content = document.querySelector('[data-slot="message-scroller-content"]');
      const first = content?.querySelector('[data-message-id]') as HTMLElement | null;
      if (viewport) viewport.style.overflowAnchor = 'none';
      if (first) first.style.marginTop = '560px';
    }, delay);
  }, delayMs);
}

test('跳转后遇到延迟布局变化仍会纠正落点，且高亮在 1.8s 后自动清除', async ({ page }) => {
  await setupOutlinePage(page, 16);
  await clickOutline(page, 'u-1');
  const target = page.locator('[data-message-id="u-1"]');
  await expect(target).toHaveAttribute('data-landed', 'true');
  await shiftLayoutAboveTarget(page, 120);
  await page.waitForTimeout(550);
  const box = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const viewport = element.closest('[data-slot="message-scroller-viewport"]')!.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, vTop: viewport.top, vBottom: viewport.bottom, vHeight: viewport.height };
  });
  expect(box.top).toBeGreaterThanOrEqual(box.vTop);
  expect(box.bottom).toBeLessThanOrEqual(box.vBottom);
  const centerOffset = Math.abs((box.top + box.bottom) / 2 - (box.vTop + box.vBottom) / 2);
  expect(centerOffset).toBeLessThan(box.vHeight * 0.2);
  await page.waitForTimeout(700);
  await expect(target).toHaveAttribute('data-landed', 'true');
  await expect(target).not.toHaveAttribute('data-landed', 'true', { timeout: 2500 });
});

test('用户在布局纠正期间滚动会立即取消自动定位', async ({ page }) => {
  await setupOutlinePage(page, 16);
  await clickOutline(page, 'u-1');
  const target = page.locator('[data-message-id="u-1"]');
  await expect(target).toHaveAttribute('data-landed', 'true');
  const viewport = page.locator('[data-slot="message-scroller-viewport"]');
  await viewport.hover();
  await page.mouse.wheel(0, 60);
  await expect(target).not.toHaveAttribute('data-landed', 'true');
  const before = await target.evaluate((element) => element.getBoundingClientRect().top);
  await shiftLayoutAboveTarget(page, 30);
  await page.waitForTimeout(450);
  const after = await target.evaluate((element) => element.getBoundingClientRect().top);
  expect(after - before).toBeGreaterThan(300);
  await expect(target).not.toHaveAttribute('data-landed', 'true');
});

test('prefers-reduced-motion 下落点保持静态淡染并在 1.8s 后清除', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupOutlinePage(page, 10);
  await clickOutline(page, 'u-1');
  const target = page.locator('[data-message-id="u-1"]');
  await expect(target).toHaveAttribute('data-landed', 'true');
  const animations = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    const marker = getComputedStyle(element, '::before');
    return { element: style.animationName, marker: marker.animationName, transition: style.transitionDuration };
  });
  expect(animations.element).toBe('none');
  expect(animations.marker).toBe('none');
  await expect(target).not.toHaveAttribute('data-landed', 'true', { timeout: 3000 });
});
