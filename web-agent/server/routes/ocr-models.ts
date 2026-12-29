import type { Express, NextFunction, Request, Response } from 'express';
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

function assertAdmin(req: Request, action: string): void {
  const role = (req as Request & { apiRole?: string }).apiRole;
  if (role && role !== 'admin') throw new MaterialError(403, 'USER_AUTHORIZATION_REQUIRED', `${action}需要管理员授权`);
}

const OCR_ENGINES = new Set(['auto', 'builtin', 'external']);

function commandPatchOf(body: Record<string, unknown>): Partial<OcrConfig> {
  const hasCommandFields = ['command', 'args', 'pdfCommand', 'pdfArgs'].some((k) => body[k] !== undefined);
  if (!hasCommandFields) return {};
  const { command, args, pdfCommand, pdfArgs } = body;
  if (typeof command !== 'string' || typeof pdfCommand !== 'string' || command.length > 2000 || pdfCommand.length > 2000) {
    throw new MaterialError(400, 'INVALID_OCR_CONFIG', 'OCR 命令和参数格式无效（需同时传 command/args/pdfCommand/pdfArgs）');
  }
  if (!Array.isArray(args) || !Array.isArray(pdfArgs) || [...args, ...pdfArgs].some((v) => typeof v !== 'string')) {
    throw new MaterialError(400, 'INVALID_OCR_CONFIG', 'OCR args/pdfArgs 必须是字符串数组');
  }
  return { command: command.trim(), args, pdfCommand: pdfCommand.trim(), pdfArgs };
}

function buildNextOcrConfig(body: Record<string, unknown>, prev: OcrConfig): OcrConfig {
  const cmd = commandPatchOf(body);
  if (body.engine !== undefined && (typeof body.engine !== 'string' || !OCR_ENGINES.has(body.engine))) {
    throw new MaterialError(400, 'INVALID_OCR_ENGINE', 'engine 仅支持 auto / builtin / external');
  }
  if (body.idleMs !== undefined) {
    const n = body.idleMs;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 600_000) {
      throw new MaterialError(400, 'INVALID_OCR_IDLE_MS', 'idleMs 需为 0–600000 的整数（0 表示用完即停）');
    }
  }
  return {
    ...prev,
    ...(typeof body.engine === 'string' ? { engine: body.engine as OcrConfig['engine'] } : {}),
    ...(typeof body.idleMs === 'number' ? { idleMs: body.idleMs } : {}),
    ...cmd,
  };
}

export function handlePutOcrConfig(req: Request, res: Response, kernel: KernelLike): void {
  assertAdmin(req, 'OCR 配置');
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (JSON.stringify(body).length > 16000) throw new MaterialError(400, 'INVALID_OCR_CONFIG', 'OCR 配置过大');
  const prev = kernel.config.get<OcrConfig>('document.ocr', {});
  const next = buildNextOcrConfig(body, prev);
  kernel.config.setPersistent('document.ocr', next);
  // 切到外部引擎立即释放内置子进程内存；OCR handler 每次实时读取 config，下一次调用即生效。
  if (next.engine === 'external' && prev.engine !== 'external') documentSvc(kernel)?.stopOcrProcess?.();
  res.json({ ok: true, config: next });
}

export async function handleOcrModelsInstall(req: Request, res: Response, kernel: KernelLike): Promise<void> {
  assertAdmin(req, '安装内置 OCR 模型');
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

function wrapOcrRoute(fn: (req: Request, res: Response, kernel: KernelLike) => unknown, kernel: KernelLike) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res, kernel))
      .catch((error: unknown) => {
        if (res.headersSent) return next(error);
        const status = error instanceof MaterialError ? error.status : 400;
        const code = error instanceof MaterialError ? error.code : 'OCR_ROUTE_ERROR';
        res.status(status).json({ error: error instanceof Error ? error.message : String(error), code });
      });
  };
}

/** 内置 OCR 子进程停止与模型卸载路由（复用 service:document 端口，server 层不直接 import core）。 */
export function registerOcrRuntimeRoutes(app: Express, deps: RouteDeps): void {
  const kernel = deps.kernel;
  app.post(
    '/api/document/ocr/process/stop',
    wrapOcrRoute((req, res, k) => {
      assertAdmin(req, '停止内置 OCR 进程');
      const svc = documentSvc(k);
      if (!svc?.stopOcrProcess) throw new MaterialError(503, 'DOCUMENT_PLUGIN_UNAVAILABLE', '文件处理服务未就绪');
      res.json({ ok: true, runtime: svc.stopOcrProcess() });
    }, kernel),
  );
  app.post(
    '/api/document/ocr/models/uninstall',
    wrapOcrRoute(async (req, res, k) => {
      assertAdmin(req, '卸载内置 OCR 模型');
      const modelDir = resolveOcrModelsDir(k, k.config.get<OcrConfig>('document.ocr', {}));
      const svc = documentSvc(k);
      if (!modelDir || !svc?.uninstallOcrModels) throw new MaterialError(503, 'OCR_MODEL_DIR_UNAVAILABLE', '模型目录或文档服务未就绪');
      res.json({ ok: true, status: await svc.uninstallOcrModels(modelDir) });
    }, kernel),
  );
}
