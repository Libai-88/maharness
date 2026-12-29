import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { Store } from '../db';
import { registerMaterialRoutes } from '../routes/materials';
import { documentService } from '../../core/document/service';
import type { RouteDeps } from '../routes/shared';
import type { Material } from '../../kernel/material';

async function makePdf(pageCount: number, width = 300): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([width, 400]);
  return Buffer.from(await doc.save());
}

async function setup(fn: (env: { root: string; base: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'mh-pdf-pages-'));
  const store = new Store(':memory:');
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    (req as typeof req & { tenantId?: string }).tenantId = req.get('x-maharness-tenant');
    next();
  });
  const config = new Map<string, unknown>([['sandboxRoot', root]]);
  registerMaterialRoutes(app, {
    store,
    kernel: {
      rootDir: root,
      config: {
        get: (key: string, fallback: unknown) => config.get(key) ?? fallback,
        setPersistent: (k: string, v: unknown) => config.set(k, v),
      },
      plugins: { resolveService: () => documentService, list: () => [] },
    },
  } as unknown as RouteDeps);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await fn({ root, base });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function upload(base: string, name: string, body: string | Buffer, tenant?: string): Promise<Material> {
  const res = await fetch(`${base}/api/materials/import?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...(tenant ? { 'x-maharness-tenant': tenant } : {}) },
    body,
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()) as Material;
}

test('PDF 页面工具箱 HTTP：合并/抽取另存为新材料、原件不变、跨租户与非法输入被拒绝', async () => {
  await setup(async ({ root, base }) => {
    const a = await upload(base, '甲.pdf', await makePdf(3, 300));
    const b = await upload(base, '乙.pdf', await makePdf(2, 500));
    const originalBytes = readFileSync(join(root, a.path));

    const mergeRes = await fetch(`${base}/api/materials/${a.id}/pdf-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'merge', sourceIds: [b.id], version: a.version, pageNumbers: true }),
    });
    assert.equal(mergeRes.status, 201, await mergeRes.clone().text());
    const merged = (await mergeRes.json()) as { material: Material; pageCount: number };
    assert.equal(merged.pageCount, 5);
    assert.notEqual(merged.material.id, a.id);
    const savedBytes = readFileSync(join(root, merged.material.path));
    assert.equal((await PDFDocument.load(savedBytes)).getPageCount(), 5);
    assert.equal((await PDFDocument.load(savedBytes)).getPage(0).getSize().width, 300);
    assert.equal((await PDFDocument.load(savedBytes)).getPage(3).getSize().width, 500);

    // 原件内容与版本完全不变
    assert.deepEqual(readFileSync(join(root, a.path)), originalBytes);
    const preview = await fetch(`${base}/api/materials/${merged.material.id}/preview?version=${merged.material.version}`);
    assert.equal(preview.status, 200);

    // 抽取第 3 页并重排 [3,1]
    const reRes = await fetch(`${base}/api/materials/${a.id}/pdf-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'reorder', order: [3, 1] }),
    });
    assert.equal(reRes.status, 201);
    assert.equal(((await reRes.json()) as { pageCount: number }).pageCount, 2);

    // 跨租户拿不到主材料
    const cross = await fetch(`${base}/api/materials/${a.id}/pdf-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-maharness-tenant': 'other-tenant' },
      body: JSON.stringify({ operation: 'extract', pages: '1' }),
    });
    assert.equal(cross.status, 404);

    // 非 PDF 合并与非法 operation 拒绝
    const md = await upload(base, 'note.md', '# 标题');
    const notPdf = await fetch(`${base}/api/materials/${a.id}/pdf-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'merge', sourceIds: [md.id] }),
    });
    assert.equal(notPdf.status, 400);
    const badOp = await fetch(`${base}/api/materials/${a.id}/pdf-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'explode' }),
    });
    assert.equal(badOp.status, 400);
  });
});
