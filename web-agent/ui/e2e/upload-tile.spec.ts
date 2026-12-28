import { expect, test, type Page } from '@playwright/test';
import type { Material } from '../src/material-api';
import { setupTaskPage } from './run-fixture';

const SLOW_UPLOAD_BYTES_PER_SECOND = 300 * 1024;
const version = 'c'.repeat(64);

function mockMaterial(name: string): Material {
  return {
    id: `material-${name}`,
    version,
    name,
    path: `imports/${name}`,
    format: 'markdown',
    size: 8,
    workspace: 'fixture',
    createdAt: 0,
  };
}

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

async function setupUploadPage(page: Page) {
  await installPersistentEvents(page);
  await setupTaskPage(page);
  await page.route('**/api/materials/capabilities', (route) =>
    route.fulfill({ json: { document: true, search: true, ocr: { image: false, pdf: false, status: 'not_configured', config: {} } } }),
  );
  // big-report.pdf 不拦截：走真实后端上传，并用 CDP 限速让 XHR 进度逐步推进。
  await page.route(/\/api\/materials\/import\?(?!name=big-report\.pdf)/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? 'file';
    if (name === 'failed.pdf') return route.fulfill({ status: 413, json: { error: '测试上传限制' } });
    return route.fulfill({ json: mockMaterial(name) });
  });
}

async function throttleUpload(page: Page, bytesPerSecond: number | null) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: -1,
    uploadThroughput: bytesPerSecond ?? -1,
  });
}

test('附件上传以真实字节进度驱动粒子瓦片，可在上传中取消', async ({ page }, testInfo) => {
  await setupUploadPage(page);
  await throttleUpload(page, SLOW_UPLOAD_BYTES_PER_SECOND);
  const input = page.getByLabel('上传任务文件');
  await input.setInputFiles({ name: 'big-report.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(1_500_000, 7) });

  const uploadingTile = page.getByRole('button', { name: /正在上传 big-report\.pdf/ });
  await expect(uploadingTile).toBeVisible({ timeout: 5000 });
  await page.waitForTimeout(1900);
  const tray = page.locator('.chat-upload-tray');
  await expect(tray).toBeVisible();
  await tray.screenshot({ path: testInfo.outputPath('upload-tile-progress.png') });
  await page.screenshot({ path: testInfo.outputPath('upload-tile-uploading.png') });
  await expect(page.getByRole('button', { name: '移除附件 big-report.pdf' })).toHaveCount(0);

  await uploadingTile.click();
  await expect(page.getByText('已取消上传 big-report.pdf', { exact: true })).toBeVisible();
  await expect(page.locator('.chat-upload-tray')).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByRole('button', { name: '移除附件 big-report.pdf' })).toHaveCount(0);

  await input.setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# 笔记') });
  await expect(page.getByRole('button', { name: '移除附件 notes.md' })).toBeVisible({ timeout: 8000 });
  await page.screenshot({ path: testInfo.outputPath('upload-tile-done.png') });
  await expect(page.locator('.chat-upload-tray')).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole('button', { name: '移除附件 notes.md' })).toBeVisible();
});

test('上传失败时瓦片抖动并化作尘粒，保留错误详情和任务草稿', async ({ page }, testInfo) => {
  await setupUploadPage(page);
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill('核对上传失败的文件');
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  await page.getByLabel('上传任务文件').setInputFiles({ name: 'failed.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken') });
  await expect(page.locator('.chat-upload-tray')).toBeVisible();
  await expect(page.getByText('failed.pdf 上传失败', { exact: true })).toBeVisible({ timeout: 8000 });
  await expect(page.getByText('测试上传限制', { exact: true })).toBeVisible();
  await expect(page.locator('.chat-upload-tray')).toHaveCount(0, { timeout: 6000 });
  await expect(input).toHaveValue('核对上传失败的文件');
  await page.screenshot({ path: testInfo.outputPath('upload-tile-failed.png') });
  expect(consoleErrors).toEqual([]);
});

test('减弱动效下上传瓦片仍静态可见并正常完成', async ({ page }) => {
  await setupUploadPage(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByLabel('上传任务文件').setInputFiles({ name: 'calm.md', mimeType: 'text/markdown', buffer: Buffer.from('calm') });
  await expect(page.locator('.chat-upload-tray')).toBeVisible();
  await expect(page.getByRole('button', { name: '移除附件 calm.md' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.chat-upload-tray')).toHaveCount(0, { timeout: 8000 });
  expect(errors).toEqual([]);
});
