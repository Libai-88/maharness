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
    const state = window as unknown as { emitBeam: (event: string, data: unknown) => void; endBeam: () => void };
    window.fetch = (...args) => {
      if (/\/api\/v2\/runs\/[^/]+\/events/.test(String(args[0]))) {
        let seq = 0;
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                state.emitBeam = (event, data) => {
                  if (event === 'done') (window as unknown as { liveTaskDone?: boolean }).liveTaskDone = true;
                  controller.enqueue(encoder.encode(`id: ${++seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
                };
                state.endBeam = () => controller.close();
                state.emitBeam('start', { traceId: 'beam-live' });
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

test('流式运行中在输入卡片底边显示流光描边，结束后退场且不拦截输入', async ({ page }, testInfo) => {
  await installPersistentEvents(page);
  await setupTaskPage(page);
  await mockLiveTaskEvents(page);
  await installLiveStream(page);

  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const beam = page.getByTestId('composer-run-beam');
  const card = page.locator('.chat-composer-card');
  await expect(card).toBeVisible();
  await expect(beam).toHaveCount(0);

  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill('检查运行态流光描边');
  await input.press('Enter');
  await page.waitForFunction(() => typeof (window as unknown as { emitBeam?: unknown }).emitBeam === 'function');

  await expect(beam).toHaveCount(1);
  await expect(beam).toBeVisible();
  await expect(beam).toHaveAttribute('data-active', '');
  const geometry = await page.evaluate(() => {
    const beamEl = document.querySelector('[data-testid="composer-run-beam"]');
    const cardEl = document.querySelector('.chat-composer-card');
    if (!beamEl || !cardEl) return null;
    const b = beamEl.getBoundingClientRect();
    const c = cardEl.getBoundingClientRect();
    const cardStyle = getComputedStyle(cardEl);
    const bl = Number.parseFloat(cardStyle.borderLeftWidth) || 0;
    const br = Number.parseFloat(cardStyle.borderRightWidth) || 0;
    const bt = Number.parseFloat(cardStyle.borderTopWidth) || 0;
    const bb = Number.parseFloat(cardStyle.borderBottomWidth) || 0;
    const style = getComputedStyle(beamEl);
    const after = getComputedStyle(beamEl, '::after');
    return {
      // 输入卡片 overflow:hidden 且 1px 边框，流光绝对定位 inset:0 对齐卡片内可绘制区域（padding box）。
      delta: [
        Math.abs(b.x - (c.x + bl)),
        Math.abs(b.y - (c.y + bt)),
        Math.abs(b.width - (c.width - bl - br)),
        Math.abs(b.height - (c.height - bt - bb)),
      ],
      pointerEvents: style.pointerEvents,
      zIndex: style.zIndex,
      afterContent: after.content,
      afterPosition: after.position,
      borderRadius: style.borderRadius,
    };
  });
  expect(geometry).not.toBeNull();
  expect(geometry?.delta.every((d) => d < 1)).toBe(true);
  expect(geometry?.borderRadius).toBe('19px');
  expect(geometry?.pointerEvents).toBe('none');
  expect(geometry?.afterContent).not.toBe('none');
  expect(geometry?.afterPosition).toBe('absolute');

  // 流光不拦截输入：运行中仍能继续在输入框追加文字。
  await input.click();
  await page.keyboard.type('（补充）');
  await expect(input).toHaveValue('（补充）');

  // 等流光行走到卡片底边中段再截图，保证证据图能看到真实描边。
  await page.waitForTimeout(1100);
  await page.screenshot({ path: testInfo.outputPath('composer-run-beam.png') });
  await page.locator('[data-testid="chat-composer"]').screenshot({ path: testInfo.outputPath('composer-run-beam-crop.png') });

  // 切到暗色主题：描边跟随应用主题而非仅系统偏好。
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await expect(beam).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('composer-run-beam-dark.png') });

  await page.evaluate(() => {
    const state = window as unknown as { emitBeam: (event: string, data: unknown) => void; endBeam: () => void };
    state.emitBeam('done', { content: '运行结束。', usage: { input: 20, output: 10 }, cost: 0 });
    state.emitBeam('end', {});
    state.endBeam();
  });
  await expect(page.getByTestId('msg-bubble-assistant').last()).toContainText('运行结束。');
  await expect(beam).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('减弱动效下流光描边不产生动画或控制台错误', async ({ page }) => {
  await installPersistentEvents(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupTaskPage(page);
  await mockLiveTaskEvents(page);
  await installLiveStream(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill('减弱动效检查');
  await input.press('Enter');
  await page.waitForFunction(() => typeof (window as unknown as { emitBeam?: unknown }).emitBeam === 'function');
  const beam = page.getByTestId('composer-run-beam');
  await page.waitForTimeout(300);
  await expect(beam).toHaveCount(0);

  await page.evaluate(() => {
    const state = window as unknown as { emitBeam: (event: string, data: unknown) => void; endBeam: () => void };
    state.emitBeam('done', { content: '完成。', usage: { input: 1, output: 1 }, cost: 0 });
    state.emitBeam('end', {});
    state.endBeam();
  });
  await expect(beam).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
