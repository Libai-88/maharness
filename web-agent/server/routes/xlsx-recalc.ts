/**
 * server/routes/xlsx-recalc.ts —— XLSX 公式重算 HTTP 路由（POST /api/materials/:id/xlsx-recalc）。
 *
 * 复用现有材料版本校验、租户隔离与沙箱路径防护；在 worker 中重算公式缓存值后另存为
 * imports/<uuid>/ 下的新 XLSX 并注册为新材料，永不覆盖原件。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { isProtectedWritePath, resolveInSandbox } from '../../kernel/sandbox';
import { assertTenantStorage, invalidateTenantStorage, TenantStorageQuotaError } from '../tenant-quota';
import { MATERIAL_MAX_BYTES, MaterialError } from '../materials';
import { requestWorkspace, tenantIdOf, type RouteDeps } from './shared';
import type { DocumentService } from '../host/adapters/document';

type XlsxReport = Awaited<ReturnType<DocumentService['recalcXlsx']>>['report'];

async function persistXlsxResult(deps: RouteDeps, bytes: Buffer, tenantId: string, workspace: string, sourceName: string) {
  if (bytes.length > MATERIAL_MAX_BYTES) throw new MaterialError(413, 'MATERIAL_TOO_LARGE', '结果 XLSX 超过 20 MB');
  const base = deps.kernel.config.get<string>('sandboxRoot', deps.kernel.rootDir);
  assertTenantStorage({
    base,
    tenantId,
    limitBytes: deps.store.getTenant(tenantId)?.maxStorageBytes ?? 0,
    additionalBytes: bytes.length,
  });
  const materialId = randomUUID();
  const stem =
    basename(sourceName, '.xlsx')
      .replace(/[^\p{L}\p{N}._-]/gu, '_')
      .slice(0, 60) || 'recalc';
  const relPath = join('imports', materialId, `${stem}-recalc.xlsx`);
  const file = resolveInSandbox(workspace, relPath);
  if (isProtectedWritePath(file, workspace)) throw new MaterialError(403, 'MATERIAL_DENIED', '拒绝写入受保护路径');
  await mkdir(resolveInSandbox(workspace, join(relPath, '..')), { recursive: true });
  try {
    await writeFile(file, bytes, { flag: 'wx' });
    const material = deps.store.materials.register(tenantId, workspace, relPath, deps.kernel.rootDir, materialId);
    invalidateTenantStorage(tenantId);
    return material;
  } catch (error) {
    await rm(file, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function runXlsxRecalc(req: Request, res: Response, deps: RouteDeps) {
  const tenantId = tenantIdOf(req);
  const id = String(req.params.id);
  const primary = deps.store.materials.get(id, tenantId);
  if (primary.format !== 'xlsx') throw new MaterialError(400, 'ONLY_XLSX_SUPPORTED', `文件 ${primary.name} 不是 XLSX`);
  const documents = deps.kernel.plugins.resolveService('service:document') as DocumentService | undefined;
  if (!documents?.recalcXlsx) throw new MaterialError(503, 'DOCUMENT_UNAVAILABLE', '文档插件未启用，请在插件设置中启用');
  const version = typeof req.body?.version === 'string' && req.body.version ? req.body.version : primary.version;
  const workspace = primary.workspace || requestWorkspace(req, deps);
  const { bytes } = deps.store.materials.resolve({ id, version }, tenantId, workspace, deps.kernel.rootDir);
  const result = await documents.recalcXlsx(bytes);
  const report: XlsxReport = result.report;
  const material = await persistXlsxResult(deps, Buffer.from(result.bytes), tenantId, workspace, primary.name);
  return res.status(201).json({ material, report });
}

function wrap(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch((error: unknown) => {
        if (res.headersSent) return next(error);
        const status = error instanceof MaterialError ? error.status : error instanceof TenantStorageQuotaError ? 413 : 400;
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'MATERIAL_ERROR';
        res.status(status).json({ error: error instanceof Error ? error.message : String(error), code });
      });
  };
}

export function registerXlsxRecalcRoute(app: Express, deps: RouteDeps): void {
  app.post(
    '/api/materials/:id/xlsx-recalc',
    wrap((req, res) => runXlsxRecalc(req, res, deps)),
  );
}
