import { expect, test, type Page } from '@playwright/test';
import { setupOutlinePage } from './outline-fixture';
import { setupTaskPage } from './run-fixture';

const CONTRAST_SAMPLE = `
window.__visualContrast = (function () {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  function parse(color) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
  }
  function blend(top, bottom) {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / a,
      g: (top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / a,
      b: (top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / a,
      a,
    };
  }
  function channel(value) {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  }
  function luminance(color) {
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  }
  function effectiveBackground(element) {
    const layers = [];
    let node = element;
    while (node) {
      const background = parse(getComputedStyle(node).backgroundColor);
      if (background.a > 0.001) layers.push(background);
      if (background.a >= 0.999) break;
      node = node.parentElement;
    }
    const dark = document.documentElement.classList.contains('dark');
    let base = dark ? { r: 17, g: 17, b: 17, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) base = blend(layers[index], base);
    return base;
  }
  function contrastOf(element) {
    const background = effectiveBackground(element);
    const style = getComputedStyle(element);
    let foreground = parse(style.color);
    let opacity = 1;
    let node = element;
    while (node) {
      opacity *= Number.parseFloat(getComputedStyle(node).opacity || '1');
      node = node.parentElement;
    }
    foreground = { ...foreground, a: foreground.a * opacity };
    const composited = blend(foreground, background);
    const lighter = Math.max(luminance(composited), luminance(background));
    const darker = Math.min(luminance(composited), luminance(background));
    return (lighter + 0.05) / (darker + 0.05);
  }
  function rectOf(selector) {
    const element = document.querySelector(selector);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
  }
  return { rectOf, contrastOf };
})();
`;

async function installVisualHelper(page: Page): Promise<void> {
  await page.addScriptTag({ content: CONTRAST_SAMPLE });
}

interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

async function geometry(page: Page, selector: string): Promise<Geometry | null> {
  return page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
    };
  }, selector);
}

async function contrast(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const api = (window as unknown as { __visualContrast?: { contrastOf(el: Element): number } }).__visualContrast;
    const element = document.querySelector(sel);
    if (!api || !element) throw new Error(`缺少对比度辅助函数或未找到采样元素：${sel}`);
    return api.contrastOf(element);
  }, selector);
}

async function assertContrast(page: Page, samples: { selector: string; min?: number }[]): Promise<void> {
  for (const sample of samples) {
    const value = await contrast(page, sample.selector);
    expect(value, `${sample.selector} 对比度 ${value.toFixed(2)} 应达到 WCAG AA`).toBeGreaterThanOrEqual(sample.min ?? 4.5);
  }
}

async function switchTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((next) => {
    localStorage.setItem('maharness-theme', next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle('dark', next === 'dark');
  }, theme);
  await page.waitForTimeout(350);
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    inner: window.innerWidth,
    bodyScroll: document.body.scrollWidth,
  }));
  expect(Math.max(overflow.scroll, overflow.bodyScroll)).toBeLessThanOrEqual(overflow.inner + 1);
  expect(overflow.client).toBeLessThanOrEqual(overflow.inner);
}

test('视觉契约：欢迎首屏几何不重叠、不溢出，明暗主题正文达到 WCAG AA 对比度', async ({ page }) => {
  await setupTaskPage(page);
  await expect(page.getByTestId('chat-welcome')).toBeVisible();
  await installVisualHelper(page);
  await assertNoHorizontalOverflow(page);
  const hero = await geometry(page, '[data-testid="chat-welcome"]');
  const title = await geometry(page, '[data-testid="chat-welcome"] h1');
  const tagline = await geometry(page, '.chat-hero-tagline');
  const starter = await geometry(page, '.chat-starter');
  const composer = await geometry(page, 'textarea[aria-label="消息"]');
  expect(hero).not.toBeNull();
  expect(title).not.toBeNull();
  expect(tagline).not.toBeNull();
  expect(starter).not.toBeNull();
  expect(composer).not.toBeNull();
  expect(hero!.left).toBeGreaterThanOrEqual(0);
  expect(hero!.right).toBeLessThanOrEqual(1440);
  expect(title!.width).toBeGreaterThan(120);
  expect(title!.height).toBeGreaterThan(40);
  expect(title!.bottom).toBeLessThanOrEqual(tagline!.top + 1);
  expect(tagline!.bottom).toBeLessThanOrEqual(starter!.top);
  expect(starter!.width).toBeGreaterThanOrEqual(180);
  expect(starter!.height).toBeGreaterThanOrEqual(36);
  expect(composer!.top).toBeLessThan(900);
  expect(composer!.right).toBeLessThanOrEqual(1440);

  await assertContrast(page, [
    { selector: '[data-testid="chat-welcome"] h1', min: 3 },
    { selector: '.chat-greeting' },
    { selector: '.chat-hero-tagline' },
    { selector: '.chat-starter' },
  ]);
  await switchTheme(page, 'dark');
  await assertContrast(page, [
    { selector: '[data-testid="chat-welcome"] h1', min: 3 },
    { selector: '.chat-greeting' },
    { selector: '.chat-hero-tagline' },
    { selector: '.chat-starter' },
  ]);
  if (process.env.PW_VISUAL_PIXEL === '1') {
    await expect(page).toHaveScreenshot('welcome-dark.png', { animations: 'disabled', maxDiffPixels: 120 });
  }
});

test('视觉契约：消息气泡与确认卡片不溢出、不重叠，明暗主题文字达到 WCAG AA 对比度', async ({ page }) => {
  const now = Date.now();
  await page.route('**/api/cards**', (route) =>
    route.fulfill({
      json: {
        cards: [
          {
            id: 'card_visual_q',
            kind: 'question',
            status: 'pending',
            title: '视觉契约确认卡片',
            body: '确认卡片在桌面视口内保持可读布局。',
            payload: {
              options: [
                { id: 'a', label: '保持稳定布局', description: '不挤压消息气泡与输入区' },
                { id: 'b', label: '允许卡片换行' },
              ],
              allowFreeText: true,
            },
            sessionId: 'outline-session',
            createdAt: now,
            expiresAt: now + 300_000,
            cardToken: 'tok_visual_q',
          },
          {
            id: 'card_visual_s',
            kind: 'secret',
            status: 'pending',
            title: '请填写发布令牌',
            body: '只写入本机加密保管库。',
            payload: { secretRef: 'deploy.token' },
            sessionId: 'outline-session',
            createdAt: now,
            expiresAt: now + 300_000,
            cardToken: 'tok_visual_s',
          },
        ],
      },
    }),
  );
  await setupOutlinePage(page, 4);
  const question = page.getByTestId('card-question');
  await expect(question).toBeVisible();
  await installVisualHelper(page);
  await assertNoHorizontalOverflow(page);
  const bubble = await geometry(page, '[data-testid="msg-bubble-assistant"]');
  const card = await geometry(page, '[data-testid="card-question"]');
  const secret = await geometry(page, '[data-testid="card-secret"]');
  const option = await geometry(page, '[data-testid="card-question"] button[aria-pressed]');
  expect(bubble).not.toBeNull();
  expect(card).not.toBeNull();
  expect(secret).not.toBeNull();
  expect(option).not.toBeNull();
  expect(bubble!.left).toBeGreaterThanOrEqual(0);
  expect(bubble!.right).toBeLessThanOrEqual(1440);
  expect(card!.left).toBeGreaterThanOrEqual(0);
  expect(card!.right).toBeLessThanOrEqual(1440);
  expect(secret!.top).toBeGreaterThanOrEqual(card!.bottom);
  expect(option!.height).toBeGreaterThanOrEqual(32);
  expect(card!.width).toBeGreaterThan(220);

  const bubbleRects = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-message-id]')).map((element) => {
      const rect = element.getBoundingClientRect();
      return { id: element.getAttribute('data-message-id') ?? '', top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    }),
  );
  expect(bubbleRects.length).toBeGreaterThanOrEqual(4);
  for (const rect of bubbleRects) {
    expect(rect.left).toBeGreaterThanOrEqual(-1);
    expect(rect.right).toBeLessThanOrEqual(1441);
  }
  for (let index = 1; index < bubbleRects.length; index += 1) {
    expect(bubbleRects[index].top).toBeGreaterThanOrEqual(bubbleRects[index - 1].top);
  }

  await expect(page.locator('[data-testid="msg-bubble-assistant"] p').first()).toBeVisible();
  await assertContrast(page, [
    { selector: '[data-testid="msg-bubble-assistant"] p' },
    { selector: '[data-testid="msg-bubble-user"]' },
    { selector: '[data-testid="card-question"] p' },
    { selector: '[data-testid="card-question"] button[aria-pressed]' },
  ]);
  await switchTheme(page, 'dark');
  await assertContrast(page, [
    { selector: '[data-testid="msg-bubble-assistant"] p' },
    { selector: '[data-testid="msg-bubble-user"]' },
    { selector: '[data-testid="card-question"] p' },
    { selector: '[data-testid="card-question"] button[aria-pressed]' },
  ]);
  if (process.env.PW_VISUAL_PIXEL === '1') {
    await expect(page).toHaveScreenshot('cards-dark.png', { animations: 'disabled', maxDiffPixels: 120 });
  }
});

test('设计令牌契约：全局半径/阴影/动效令牌与模块语义令牌落到计算样式，深色为分层墨面而非纯黑', async ({ page }) => {
  await setupTaskPage(page);
  await expect(page.getByTestId('chat-welcome')).toBeVisible();
  const tokens = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const makeProbe = (className, testId) => {
      const node = document.createElement('div');
      node.className = className;
      node.setAttribute('data-testid', testId);
      node.style.position = 'fixed';
      node.style.left = '-9999px';
      document.body.appendChild(node);
      return node;
    };
    const cardProbe = makeProbe('rounded-card', 'design-token-card');
    const panelProbe = makeProbe('rounded-panel', 'design-token-panel');
    const floatProbe = makeProbe('shadow-float', 'design-token-float');
    const stickerProbe = makeProbe('shadow-sticker', 'design-token-sticker');
    const result = {
      radius: root.getPropertyValue('--radius').trim(),
      motionFast: root.getPropertyValue('--motion-fast').trim(),
      cardRadius: getComputedStyle(cardProbe).borderTopLeftRadius,
      panelRadius: getComputedStyle(panelProbe).borderTopLeftRadius,
      shadow: getComputedStyle(floatProbe).boxShadow,
      stickerShadow: getComputedStyle(stickerProbe).boxShadow,
    };
    cardProbe.remove();
    panelProbe.remove();
    floatProbe.remove();
    stickerProbe.remove();
    return result;
  });
  expect(tokens.radius).toMatch(/^0?\.75rem$/);
  expect(tokens.motionFast).toMatch(/^(120ms|\.12s)$/);
  expect(tokens.cardRadius).toBe('18px');
  expect(tokens.panelRadius).toBe('20px');
  expect(tokens.shadow).toContain('14px 32px -22px');
  expect(tokens.stickerShadow).toContain('18px 38px -26px');

  await switchTheme(page, 'dark');
  const dark = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return {
      background: root.getPropertyValue('--background').trim().toLowerCase(),
      card: root.getPropertyValue('--card').trim().toLowerCase(),
      elevation: root.getPropertyValue('--elev-md').trim(),
    };
  });
  expect(dark.background).toBe('#0c0c0d');
  expect(dark.card).not.toBe(dark.background);
  expect(dark.elevation.length).toBeGreaterThan(0);
});
