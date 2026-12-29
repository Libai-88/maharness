import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { Store } from '../db';
import { registerMaterialRoutes } from '../routes/materials';
import { registerXlsxRecalcRoute } from '../routes/xlsx-recalc';
import { documentService } from '../../core/document/service';
import type { RouteDeps } from '../routes/shared';
import type { Material } from '../../kernel/material';

async function makeXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.getCell('A1').value = 6;
  ws.getCell('A2').value = 7;
  ws.getCell('A3').value = { formula: 'SUM(A1:A2)*2', result: 0 };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('XLSX 公式重算 HTTP：另存新材料写回正确缓存值、原件不变、非 XLSX 拒绝', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-xlsx-route-'));
  const store = new Store(':memory:');
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    (req as typeof req & { tenantId?: string }).tenantId = req.get('x-maharness-tenant');
    next();
  });
  const config = new Map<string, unknown>([['sandboxRoot', root]]);
  const deps = {
    store,
    kernel: {
      rootDir: root,
      config: { get: (key: string, fallback: unknown) => config.get(key) ?? fallback },
      plugins: { resolveService: () => documentService, list: () => [] },
    },
  } as unknown as RouteDeps;
  registerMaterialRoutes(app, deps);
  registerXlsxRecalcRoute(app, deps);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const importRes = await fetch(`${base}/api/materials/import?name=${encodeURIComponent('表.xlsx')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: await makeXlsx(),
    });
    assert.equal(importRes.status, 201, await importRes.clone().text());
    const m = (await importRes.json()) as Material;
    const originalBytes = readFileSync(join(root, m.path));

    const recalcRes = await fetch(`${base}/api/materials/${m.id}/xlsx-recalc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: m.version }),
    });
    assert.equal(recalcRes.status, 201, await recalcRes.clone().text());
    const data = (await recalcRes.json()) as { material: Material; report: { updated: number; formulaCount: number } };
    assert.notEqual(data.material.id, m.id);
    assert.equal(data.report.updated, 1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(join(root, data.material.path)) as never);
    assert.equal(wb.getWorksheet('Sheet1')!.getCell('A3').result, 26);
    assert.deepEqual(readFileSync(join(root, m.path)), originalBytes, '原件字节不变');

    const mdRes = await fetch(`${base}/api/materials/import?name=note.md`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: '# hi',
    });
    const md = (await mdRes.json()) as Material;
    const bad = await fetch(`${base}/api/materials/${md.id}/xlsx-recalc`, { method: 'POST' });
    assert.equal(bad.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
