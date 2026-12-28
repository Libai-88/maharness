import { expect, test, type Page } from '@playwright/test';
import { mockLiveTaskEvents, setupTaskPage } from './run-fixture';

async function installPersistentEvents(page: Page) {
  await page.addInitScript(() => {
    class PersistentEventSource extends EventTarget {
      readyState = 1;
      constructor(_url: string) {
        super();
        setTimeout(() => this.dispatchEvent(new Event('open')), 0);
      }
      close() {}
    }
    (window as unknown as { EventSource: typeof EventSource }).EventSource = PersistentEventSource as unknown as typeof EventSource;
  });
}

async function installLiveStream(page: Page) {
  await page.evaluate(() => {
    const originalFetch = window.fetch;
    const encoder = new TextEncoder();
    const state = window as unknown as { emitOrb: (event: string, data: unknown) => void; endOrb: () => void };
    window.fetch = (...args) => {
      if (/\/api\/v2\/runs\/[^/]+\/events/.test(String(args[0]))) {
        let seq = 0;
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                state.emitOrb = (event, data) => {
                  if (event === 'done') (window as unknown as { liveTaskDone?: boolean }).liveTaskDone = true;
                  controller.enqueue(encoder.encode(`id: ${++seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
                };
                state.endOrb = () => controller.close();
                state.emitOrb('start', { traceId: 'orb-live' });
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          ),
        );
      }
      return originalFetch(...args);
    };
  });
}

test('会话头与消息等待态使用状态球，并随流式阶段平滑变形', async ({ page }, testInfo) => {
  await installPersistentEvents(page);
  await setupTaskPage(page);
  await mockLiveTaskEvents(page);
  await installLiveStream(page);

  const headerOrb = page.locator('.chat-session-orb');
  await expect(headerOrb).toBeVisible();
  await expect(headerOrb).toHaveAttribute('data-state', 'idle');
  await expect(headerOrb.locator('canvas')).toHaveCount(1);
  await headerOrb.screenshot({ path: testInfo.outputPath('orb-idle.png') });
  const canvasSize = await headerOrb.locator('canvas').evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]);
  expect(canvasSize[0]).toBeGreaterThan(0);
  expect(canvasSize[1]).toBe(canvasSize[0]);
  const geometry = await page.evaluate(() => {
    const header = document.querySelector('header')?.getBoundingClientRect();
    const orb = document.querySelector('.chat-session-orb')?.getBoundingClientRect();
    const text = document.querySelector('[data-testid="connection-status"]')?.getBoundingClientRect();
    if (!header || !orb || !text) return null;
    return {
      inside: orb.top >= header.top && orb.bottom <= header.bottom,
      centerDelta: Math.abs(orb.top + orb.height / 2 - (text.top + text.height / 2)),
    };
  });
  expect(geometry).not.toBeNull();
  expect(geometry?.inside).toBe(true);
  expect(geometry?.centerDelta).toBeLessThan(2.5);

  await page.getByPlaceholder('跟 maharness 说点什么…（按 / 看命令）').fill('查一下 LeiBox 的接入方式');
  await page.getByPlaceholder('跟 maharness 说点什么…（按 / 看命令）').press('Enter');
  await page.waitForFunction(() => typeof (window as unknown as { emitOrb?: unknown }).emitOrb === 'function');

  const lastAssistant = page.locator('[data-slot="message"][data-align="start"]').last();
  await expect(headerOrb).toHaveAttribute('data-state', 'thinking');
  await headerOrb.screenshot({ path: testInfo.outputPath('orb-thinking.png') });
  await expect(lastAssistant.locator('.chat-trace-orb')).toBeVisible();
  await expect(lastAssistant.locator('.chat-trace-orb canvas')).toHaveCount(1);

  await page.evaluate(() =>
    (window as unknown as { emitOrb: (event: string, data: unknown) => void }).emitOrb('tool_start', {
      id: 'orb-search',
      name: 'web_search',
      args: { query: 'LeiBox thinking-orb' },
    }),
  );
  await expect(headerOrb).toHaveAttribute('data-state', 'searching');
  await headerOrb.screenshot({ path: testInfo.outputPath('orb-searching.png') });
  await page.screenshot({ path: testInfo.outputPath('status-orb-searching.png') });

  await page.evaluate(() => {
    const state = window as unknown as { emitOrb: (event: string, data: unknown) => void; endOrb: () => void };
    state.emitOrb('tool_result', { id: 'orb-search', name: 'web_search', summary: '找到 3 条相关结果。', ok: true });
    state.emitOrb('done', { content: '查好了。', usage: { input: 20, output: 10 }, cost: 0 });
    state.emitOrb('end', {});
    state.endOrb();
  });
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('查好了。');
  await expect(lastAssistant.locator('.chat-trace-orb')).toHaveCount(0);
  await expect(headerOrb).toHaveAttribute('data-state', 'done');
  await page.waitForTimeout(700);
  await headerOrb.screenshot({ path: testInfo.outputPath('orb-done.png') });
  await expect(headerOrb).toHaveAttribute('data-state', 'idle', { timeout: 5000 });
});

test('减弱动效下状态球仍静态可见且不产生控制台错误', async ({ page }, testInfo) => {
  await installPersistentEvents(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await setupTaskPage(page);
  const headerOrb = page.locator('.chat-session-orb');
  await expect(headerOrb).toHaveAttribute('data-state', 'idle');
  await expect(headerOrb.locator('canvas')).toHaveCount(1);
  await headerOrb.screenshot({ path: testInfo.outputPath('orb-reduced.png') });
  await page.screenshot({ path: testInfo.outputPath('status-orb-reduced-motion.png') });
  expect(errors).toEqual([]);
});
