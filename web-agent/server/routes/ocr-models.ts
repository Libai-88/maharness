import type { Request, Response } from 'express';
import { join, resolve } from 'node:path';
import type { DocumentService, OcrConfig } from '../host/adapters/document';
import { MaterialError } from '../materials';
import type { RouteDeps } from './shared';

type KernelLike = RouteDeps['kernel'];

export function resolveOcrModelsDir(kernel: KernelLike, ocr: OcrConfig): string | undefined {
  if (ocr.modelDir?.trim()) return resolve(ocr.modelDir.trim());
  const base = kernel.paths?.data ?? (kernel.rootDir ? join(kernel.rootDir, 'data') : undefined);
  return base ? join(base, 'ocr-models') : undefined;
}

function documentSvc(kernel: KernelLike): DocumentService | undefined {
  return kernel.plugins.resolveService('service:document') as DocumentService | undefined;
}

export function handlePutOcrConfig(req: Request, res: Response, kernel: KernelLike): void {
  const role = (req as Request & { apiRole?: string }).apiRole;
  if (role && role !== 'admin') throw new MaterialError(403, 'USER_AUTHORIZATION_REQUIRED', 'OCR 配置需要管理员授权');
  const { command, args, pdfCommand, pdfArgs } = req.body ?? {};
  if (
    typeof command !== 'string' ||
    typeof pdfCommand !== 'string' ||
    !Array.isArray(args) ||
    !Array.isArray(pdfArgs) ||
    [...args, ...pdfArgs].some((v) => typeof v !== 'string') ||
    command.length > 2000 ||
    pdfCommand.length > 2000 ||
    JSON.stringify(req.body).length > 16000
  )
    throw new MaterialError(400, 'INVALID_OCR_CONFIG', 'OCR 命令和参数格式无效');
  const prev = kernel.config.get<OcrConfig>('document.ocr', {});
  kernel.config.setPersistent('document.ocr', { ...prev, command: command.trim(), args, pdfCommand: pdfCommand.trim(), pdfArgs });
  res.json({ ok: true });
}

export async function handleOcrModelsInstall(req: Request, res: Response, kernel: KernelLike): Promise<void> {
  const role = (req as Request & { apiRole?: string }).apiRole;
  if (role && role !== 'admin') throw new MaterialError(403, 'USER_AUTHORIZATION_REQUIRED', '安装内置 OCR 模型需要管理员授权');
  const sourceDir = req.body?.sourceDir;
  if (sourceDir !== undefined && (typeof sourceDir !== 'string' || sourceDir.length > 500 || sourceDir.includes('\u0000'))) {
    throw new MaterialError(400, 'INVALID_OCR_SOURCE_DIR', '本地模型目录路径无效');
  }
  const ocr = kernel.config.get<OcrConfig>('document.ocr', {});
  const modelDir = resolveOcrModelsDir(kernel, ocr);
  if (!modelDir) throw new MaterialError(500, 'OCR_MODEL_DIR_UNAVAILABLE', '数据目录未就绪，无法存放 OCR 模型');
  const svc = documentSvc(kernel);
  if (!svc?.installOcrModels) throw new MaterialError(503, 'DOCUMENT_PLUGIN_UNAVAILABLE', '文件处理服务未就绪');
  const status = await svc.installOcrModels(modelDir, typeof sourceDir === 'string' && sourceDir.trim() ? sourceDir.trim() : undefined);
  res.json({ ok: true, status });
}
