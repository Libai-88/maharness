/**
 * server/routes/pdf-pages.ts —— PDF 页面工具箱 HTTP 处理（挂在 /api/materials/:id/pdf-pages）。
 *
 * 在现有材料库模型上完成页面级编辑：解析源材料（含版本校验、租户隔离、沙箱路径防护）→
 * 调 service:document.editPdf 在 worker 中处理 → 配额检查并另存为 imports/<uuid>/ 下的新 PDF →
 * 注册为新材料返回，前端可直接切换预览或下载，永不覆盖原 PDF。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { isProtectedWritePath, resolveInSandbox } from '../../kernel/sandbox';
import { assertTenantStorage, invalidateTenantStorage } from '../tenant-quota';
import { MATERIAL_MAX_BYTES, MaterialError } from '../materials';
import { tenantIdOf, type RouteDeps } from './shared';
import type { DocumentService } from '../host/adapters/document';

type PdfOperation = 'merge' | 'reorder' | 'extract' | 'delete' | 'rotate' | 'watermark';
type PdfSpec = Parameters<DocumentService['editPdf']>[1];
type PdfSourceItem = Parameters<DocumentService['editPdf']>[0][number];

const OPS = new Set<string>(['merge', 'reorder', 'extract', 'delete', 'rotate', 'watermark']);

interface PdfPagesBody {
  version?: string;
  operation?: string;
  sourceIds?: string[];
  pages?: string;
  order?: number[];
  degrees?: number;
  rotations?: { page: number; degrees: number }[];
  watermarkText?: string;
  pageNumbers?: boolean;
}

function validateRotations(raw: unknown): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > 5000) throw new MaterialError(400, 'INVALID_PDF_ROTATIONS', 'rotations 格式无效');
  for (const item of raw as unknown[])
    if (!item || !Number.isInteger((item as { page?: unknown }).page) || !Number.isInteger((item as { degrees?: unknown }).degrees))
      throw new MaterialError(400, 'INVALID_PDF_ROTATIONS', 'rotations 每项需含整数 page 与 degrees');
}

function validateFields(body: PdfPagesBody): PdfOperation {
  const operation = body.operation as PdfOperation;
  if (!OPS.has(operation))
    throw new MaterialError(400, 'INVALID_PDF_OPERATION', 'operation 必须是 merge / reorder / extract / delete / rotate / watermark');
  for (const key of ['pages', 'watermarkText'] as const) {
    const value = body[key];
    if (value !== undefined && (typeof value !== 'string' || value.length > 400))
      throw new MaterialError(400, 'INVALID_PDF_PAGES', `${key} 必须是长度不超过 400 的字符串`);
  }
  if (body.order !== undefined && (!Array.isArray(body.order) || body.order.some((n) => !Number.isInteger(n) || n < 1)))
    throw new MaterialError(400, 'INVALID_PDF_ORDER', 'order 必须为正整数数组');
  if (body.degrees !== undefined && (typeof body.degrees !== 'number' || !Number.isInteger(body.degrees)))
    throw new MaterialError(400, 'INVALID_PDF_DEGREES', 'degrees 必须为整数');
  validateRotations(body.rotations);
  return operation;
}

const SPEC_KEYS = ['pages', 'order', 'degrees', 'rotations', 'watermarkText', 'pageNumbers'] as const;

function parseBody(raw: PdfPagesBody | undefined): { body: PdfPagesBody; spec: PdfSpec } {
  const body = raw ?? {};
  const operation = validateFields(body);
  const spec: PdfSpec = { operation };
  for (const key of SPEC_KEYS) {
    const value = body[key];
    if (value !== undefined && value !== '' && value !== false) Object.assign(spec, { [key]: value });
  }
  return { body, spec };
}

function sourceIdsOf(primaryId: string, operation: PdfOperation, body: PdfPagesBody): string[] {
  if (operation !== 'merge') {
    if (body.sourceIds?.length) throw new MaterialError(400, 'MERGE_ONLY_SOURCES', 'sourceIds 仅用于 merge 操作');
    return [primaryId];
  }
  if (body.sourceIds !== undefined && !Array.isArray(body.sourceIds))
    throw new MaterialError(400, 'INVALID_SOURCE_IDS', 'sourceIds 必须是材料 ID 数组');
  const ids = [primaryId, ...(body.sourceIds ?? []).map(String)];
  if (ids.length < 2 || ids.length > 10) throw new MaterialError(400, 'INVALID_SOURCE_COUNT', '合并 PDF 需要 2–10 个源文件');
  return ids;
}

function loadSources(deps: RouteDeps, ids: string[], primaryVersion: string | undefined, tenantId: string, workspace: string) {
  return ids.map((id) => {
    const material = deps.store.materials.get(id, tenantId);
    if (material.format !== 'pdf') throw new MaterialError(400, 'ONLY_PDF_SUPPORTED', `文件 ${material.name} 不是 PDF`);
    const version = id === ids[0] && primaryVersion ? primaryVersion : material.version;
    return deps.store.materials.resolve({ id, version }, tenantId, workspace, deps.kernel.rootDir).bytes;
  });
}

async function persistResult(deps: RouteDeps, bytes: Buffer, tenantId: string, workspace: string, sourceName: string) {
  if (bytes.length > MATERIAL_MAX_BYTES) throw new MaterialError(413, 'MATERIAL_TOO_LARGE', '结果 PDF 超过 20 MB');
  const base = deps.kernel.config.get<string>('sandboxRoot', deps.kernel.rootDir);
  const quota = (size: number) =>
    assertTenantStorage({ base, tenantId, limitBytes: deps.store.getTenant(tenantId)?.maxStorageBytes ?? 0, additionalBytes: size });
  quota(bytes.length);
  const materialId = randomUUID();
  const stem =
    basename(sourceName, '.pdf')
      .replace(/[^\p{L}\p{N}._-]/gu, '_')
      .slice(0, 60) || 'result';
  const relPath = join('imports', materialId, `${stem}-pages.pdf`);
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

export async function handlePdfPagesEdit(req: Request, res: Response, deps: RouteDeps, workspace: string): Promise<Response> {
  const { body, spec } = parseBody(req.body as PdfPagesBody | undefined);
  const tenantId = tenantIdOf(req);
  const primaryId = String(req.params.id);
  const documents = deps.kernel.plugins.resolveService('service:document') as DocumentService | undefined;
  if (!documents) throw new MaterialError(503, 'DOCUMENT_UNAVAILABLE', '文档插件未启用，请在插件设置中启用');
  const ids = sourceIdsOf(primaryId, spec.operation, body);
  const sources: PdfSourceItem[] = loadSources(deps, ids, body.version, tenantId, workspace).map((bytes) => ({ bytes }));
  const result = await documents.editPdf(sources, spec);
  const primary = deps.store.materials.get(primaryId, tenantId);
  const material = await persistResult(deps, result.bytes, tenantId, workspace, primary.name);
  return res.status(201).json({ material, pageCount: result.pageCount });
}
