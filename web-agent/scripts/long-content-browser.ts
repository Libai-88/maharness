import assert from 'node:assert/strict';
import express from 'express';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium, type Locator, type Page } from 'playwright-core';
import { documentService } from '../core/document/service';
import type { Kernel } from '../kernel';
import type { Store } from '../server/db';
import type { RunService } from '../server/run-service';
import { registerRunRoutes } from '../server/routes/runs';
import { registerMaterialRoutes } from '../server/routes/materials';
import type { MaterialRef } from '../kernel/material';

async function checkDownload(page: Page, button: Locator, path: string, format: string) {
  const downloading = page.waitForEvent('download');
  await button.click();
  const download = await downloading;
  assert.ok(download.suggestedFilename().endsWith(`.${format}`));
  await download.saveAs(path);
  const bytes = await readFile(path);
  assert.ok((await documentService.read(bytes, format)).blocks.length > 0);
}

async function checkFinalDocument(page: Page, reportDir: string, source: MaterialRef | undefined, checks: string[]) {
  await page.reload();
  const final = page.getByTestId('run-file').filter({ hasText: '最终文件' }).last();
  await final.getByRole('button', { name: '预览', exact: true }).click();
  await page.getByTestId('material-viewer').waitFor();
  checks.push('final version persisted and previewed');
  await page.screenshot({ path: join(reportDir, 'browser-final.png'), fullPage: true });
  if (!source) return;
  await checkDownload(page, page.getByRole('button', { name: '下载文件', exact: true }), join(reportDir, 'browser-final.docx'), 'docx');
  checks.push('final DOCX downloaded and saved by the browser');
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
  await close.click();
  for (const number of [1, 2]) {
    const answer = page.getByTestId('msg-bubble-assistant').last();
    await answer.locator(`a[href*="material=${source.id}"][href*="version=${source.version}"][href$="page=${number}"]`).first().click();
    await page.getByLabel('PDF 原页预览').getByText(`${number} / 2`, { exact: true }).waitFor();
    await page.getByLabel(`PDF 第 ${number} 页`).waitFor();
    await close.click();
  }
  checks.push('both citations opened the original PDF at the cited pages');
}

interface RecoveryPageInput {
  root: string;
  reportDir: string;
  kernel: Kernel;
  store: Store;
  service: RunService;
  providerId: string;
  model: string;
  runId: string;
  source?: MaterialRef;
}

/** Isolated acceptance host using production Run and material routes with the built UI. */
export async function checkLiveRecoveryBrowser(input: RecoveryPageInput) {
  const { kernel, store, service } = input;
  const app = express();
  app.use(express.json());
  app.get('/api/sessions', (_req, res) => res.json(store.listSessions()));
  app.get('/api/sessions/:id/messages', (req, res) => res.json(store.listMessages(String(req.params.id))));
  app.get('/api/models', (_req, res) =>
    res.json([{ id: `${input.providerId}@${input.model}`, provider: input.providerId, model: input.model, label: input.model }]),
  );
  app.get('/api/providers', (_req, res) => res.json([{ id: input.providerId, model: input.model, enabled: true, hasKey: true }]));
  app.get('/api/plugins', (_req, res) => res.json([]));
  app.get('/api/plugins/diagnostics', (_req, res) => res.json([]));
  app.get('/api/nav', (_req, res) => res.json({ items: [] }));
  app.get('/api/commands', (_req, res) => res.json([]));
  app.get('/api/plugins/goal-plan/plan', (_req, res) => res.json({ plan: null }));
  app.get('/api/events', (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': connected' + String.fromCharCode(10, 10));
  });
  registerRunRoutes(app, { kernel, store }, service);
  registerMaterialRoutes(app, { kernel, store });
  app.use(express.static(join(input.root, 'ui/dist')));
  app.get('/', (_req, res) => res.sendFile(join(input.root, 'ui/dist/index.html')));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as { port: number };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const checks: string[] = [];
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROMIUM_EXECUTABLE_PATH });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    await page.goto(`http://127.0.0.1:${address.port}`);
    const draft = page.getByTestId('run-file').filter({ hasText: '草稿' }).last();
    await draft.waitFor();
    checks.push('persisted live draft visible');
    await draft.getByRole('button', { name: '预览', exact: true }).click();
    await page.getByTestId('material-viewer').waitFor();
    checks.push('live draft content preview');
    const format = input.source ? 'docx' : 'md';
    await checkDownload(
      page,
      page.getByRole('button', { name: '下载文件', exact: true }),
      join(input.reportDir, `browser-draft.${format}`),
      format,
    );
    checks.push('draft downloaded and saved by the browser');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.reload();
    await page.getByRole('button', { name: '继续任务', exact: true }).waitFor();
    checks.push('refresh preserved resumable state');
    await page.screenshot({ path: join(input.reportDir, 'browser-interrupted.png'), fullPage: true });
    const resumed = page.waitForResponse((response) => response.url().endsWith('/resume') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '继续任务', exact: true }).click();
    const resumeResponse = await resumed;
    assert.equal(resumeResponse.status(), 202);
    assert.equal((await resumeResponse.json()).id, input.runId);
    checks.push('resume through production HTTP route');
    for (let i = 0; i < 900; i++) {
      const status = service.get(input.runId, 'default').status;
      if (!['queued', 'running', 'waiting_approval', 'stopping'].includes(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.equal(service.get(input.runId, 'default').status, 'completed');
    checks.push('real model completed after browser resume');
    await checkFinalDocument(page, input.reportDir, input.source, checks);
    writeFileSync(
      join(input.reportDir, 'browser-validation.json'),
      JSON.stringify(
        {
          kind: 'live-model-browser',
          passed: true,
          checks,
          authenticationTesting: 'separate deterministic tests',
          host: 'isolated loopback acceptance host with production Run/material routes and built UI',
          humanReview: false,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    writeFileSync(
      join(input.reportDir, 'browser-validation.json'),
      JSON.stringify({ kind: 'live-model-browser', passed: false, checks, error: String(error), humanReview: false }, null, 2),
    );
    throw error;
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
