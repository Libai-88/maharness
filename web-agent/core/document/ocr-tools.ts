/**
 * OCR 工具注册（ocr_image / ocr_pdf）：
 * 支持双引擎自动路由——已安装官方 RapidOCR ONNX 模型时默认走内置零配置中文 OCR；
 * 管理员显式配置 document.ocr.command 时保留完整外部命令模式（兼容原有脚本与权限审计）。
 */
import { readFile, readdir, rm, stat, mkdtemp } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Plugin, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { isReadDeniedFor, resolveToolPath } from '../tools-fs/sdk';
import { type OcrConfig, resolveOcrModelDir, runBuiltinOcr, runCommand } from './ocr-host';
import { inspectOcrModels } from './ocr-models';

type OcrPluginContext = Parameters<NonNullable<Plugin['onLoad']>>[0];

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHARS = 40_000;
const OCR_EXTS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp']);
const BUILTIN_NOT_READY_MSG =
  'OCR 未配置：内置中文 OCR 模型尚未安装。请在「设置 → 文件与资料 → OCR」点击一键下载（约 16 MB，存于本机数据目录），或配置 document.ocr.command 外部命令。';

const OCR_IMAGE_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '沙箱内图片路径' },
    maxChars: { type: 'integer', minimum: 100, maximum: MAX_CHARS },
  },
  required: ['path'],
} satisfies Record<string, unknown>;

const OCR_IMAGE_OUTPUT = {
  type: 'object',
  required: ['path', 'text', 'chars', 'truncated'],
  properties: {
    path: { type: 'string' },
    text: { type: 'string' },
    chars: { type: 'integer' },
    truncated: { type: 'boolean' },
    command: { type: 'string' },
    engine: { type: 'string' },
    lines: { type: 'array' },
  },
} satisfies Record<string, unknown>;

const OCR_PDF_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '沙箱内 PDF 路径' },
    maxPages: { type: 'integer', minimum: 1, maximum: 20, description: '最多 OCR 页数，默认 5' },
    maxChars: { type: 'integer', minimum: 100, maximum: MAX_CHARS },
  },
  required: ['path'],
} satisfies Record<string, unknown>;

const OCR_PDF_OUTPUT = {
  type: 'object',
  required: ['path', 'pages', 'text', 'rendered', 'truncated'],
  properties: {
    path: { type: 'string' },
    pages: { type: 'array' },
    text: { type: 'string' },
    rendered: { type: 'integer' },
    truncated: { type: 'boolean' },
    engine: { type: 'string' },
    totalPages: { type: 'integer' },
  },
} satisfies Record<string, unknown>;

function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clampChars(value: number | undefined): number {
  return Math.max(100, Math.min(MAX_CHARS, Math.floor(Number(value) || MAX_CHARS)));
}

async function guardOcrFile(
  raw: string,
  exts: Set<string>,
  tctx: ToolContext,
  rootDir: string,
  label: string,
): Promise<{ file?: string; error?: string }> {
  const file = resolveToolPath(tctx, raw);
  if (isReadDeniedFor(tctx, file, tctx.sandboxRoot, rootDir)) return { error: '拒绝读取受保护路径' };
  const ext = extname(file).toLowerCase();
  if (!exts.has(ext)) return { error: `${label} 不支持的格式: ${ext || '(无扩展名)'}` };
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return { error: `${label}不存在: ${raw}` };
  if (info.size > MAX_BYTES) return { error: `${label}超过 ${MAX_BYTES} 字节上限` };
  return { file };
}

type ToolResult = Record<string, unknown> & { ok: boolean };

async function externalImageOcr(cfg: OcrConfig, file: string, raw: string, maxChars: number, tctx: ToolContext): Promise<ToolResult> {
  const configured = Array.isArray(cfg.args) && cfg.args.length ? cfg.args : ['{file}', 'stdout'];
  const argv = configured.map((arg) => arg.replaceAll('{file}', file));
  if (!configured.some((arg) => arg.includes('{file}'))) argv.push(file);
  if (argv.some((arg) => /[\r\n]/.test(arg))) return { ok: false, error: 'OCR 参数不得包含换行' };
  const timeoutMs = Math.max(1_000, Math.min(120_000, Math.floor(Number(cfg.timeoutMs) || 30_000)));
  try {
    const result = await runCommand(String(cfg.command), argv, tctx.sandboxRoot, timeoutMs, tctx.signal);
    const text = normalizeText(result.stdout);
    if (result.code !== 0) {
      return {
        ok: false,
        error: `OCR 失败（exit ${result.code}）: ${result.stderr.slice(0, 500) || '外部引擎未成功完成'}`,
        data: { text: text.slice(0, maxChars), partial: true },
      };
    }
    return {
      ok: true,
      data: {
        path: raw,
        text: text.slice(0, maxChars),
        chars: text.length,
        truncated: text.length > maxChars,
        command: cfg.command,
        engine: 'external',
      },
      evidence: [{ kind: 'content', label: `OCR ${raw}`, value: text.slice(0, 500) }],
    };
  } catch (err) {
    return { ok: false, error: `OCR 执行失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function externalArgvForFile(cfg: OcrConfig, pageFile: string): string[] {
  const configured = Array.isArray(cfg.args) && cfg.args.length ? cfg.args : ['{file}', 'stdout'];
  const argv = configured.map((arg) => arg.replaceAll('{file}', pageFile));
  if (!argv.some((arg) => arg.includes(pageFile))) argv.push(pageFile);
  return argv;
}

async function externalPdfOcr(
  cfg: OcrConfig,
  file: string,
  raw: string,
  maxPagesArg: number | undefined,
  maxChars: number,
  tctx: ToolContext,
): Promise<ToolResult> {
  const timeoutMs = Math.max(1_000, Math.min(120_000, Math.floor(Number(cfg.timeoutMs) || 30_000)));
  const maxPages = Math.max(1, Math.min(20, Math.floor(Number(maxPagesArg) || 5)));
  let outDir = '';
  try {
    outDir = await mkdtemp(join(tmpdir(), 'mh-pdf-ocr-'));
    const pdfArgs = (
      Array.isArray(cfg.pdfArgs) && cfg.pdfArgs.length ? cfg.pdfArgs : ['-png', '-r', '150', '{input}', '{outDir}/page']
    ).map((arg) => arg.replaceAll('{input}', file).replaceAll('{outDir}', outDir));
    const render = await runCommand(String(cfg.pdfCommand), pdfArgs, tctx.sandboxRoot, timeoutMs, tctx.signal);
    const rendered = (await readdir(outDir))
      .filter((name) => OCR_EXTS.has(extname(name).toLowerCase()))
      .sort()
      .slice(0, maxPages);
    if (!rendered.length) {
      return { ok: false, error: `PDF 页面渲染失败（exit ${render.code}）: ${render.stderr.slice(0, 500) || '没有生成图片'}` };
    }
    const pages: { page: number; text: string }[] = [];
    for (let i = 0; i < rendered.length; i++) {
      const pageFile = join(outDir, String(rendered[i]));
      const ocr = await runCommand(String(cfg.command), externalArgvForFile(cfg, pageFile), tctx.sandboxRoot, timeoutMs, tctx.signal);
      pages.push({ page: i + 1, text: normalizeText(ocr.stdout).slice(0, maxChars) });
      if (ocr.code !== 0) {
        return {
          ok: false,
          error: `第 ${i + 1} 页 OCR 失败（exit ${ocr.code}）: ${ocr.stderr.slice(0, 500) || '外部引擎未成功完成'}`,
          data: { pages, partial: true },
        };
      }
    }
    const text = pages
      .map((page) => `--- page ${page.page} ---\n${page.text}`)
      .join('\n\n')
      .slice(0, maxChars);
    return {
      ok: true,
      data: { path: raw, rendered: rendered.length, pages, text, truncated: text.length >= maxChars, engine: 'external' },
      evidence: [{ kind: 'content', label: `OCR PDF ${raw}`, value: text.slice(0, 500) }],
    };
  } catch (err) {
    return { ok: false, error: `PDF OCR 失败: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function builtinMissingResult(): ToolResult {
  return { ok: false, error: BUILTIN_NOT_READY_MSG, data: { code: 'OCR_MODELS_NOT_INSTALLED' } };
}

type BuiltinImageRes = Awaited<ReturnType<typeof import('./ocr-engine').BuiltinOcrEngine.prototype.recognizeImage>>;
type BuiltinPdfRes = Awaited<ReturnType<typeof import('./ocr-engine').BuiltinOcrEngine.prototype.recognizePdf>>;

async function builtinImageOcr(
  modelDir: string,
  file: string,
  raw: string,
  maxChars: number,
  cfg: OcrConfig,
  signal?: AbortSignal,
): Promise<ToolResult> {
  try {
    const res = await runBuiltinOcr<BuiltinImageRes>(
      modelDir,
      'image',
      await readFile(file),
      { timeoutMs: cfg.timeoutMs, idleMs: cfg.idleMs },
      signal,
    );
    const text = res.text.slice(0, maxChars);
    return {
      ok: true,
      data: {
        path: raw,
        text,
        chars: res.text.length,
        truncated: res.text.length > maxChars,
        engine: 'builtin-rapidocr',
        lines: res.lines,
      },
      evidence: [{ kind: 'content', label: `OCR ${raw}`, value: text.slice(0, 500) }],
    };
  } catch (error) {
    return { ok: false, error: `内置 OCR 执行失败: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function handleOcrImage(
  args: { path?: string; maxChars?: number },
  tctx: ToolContext,
  ctx: OcrPluginContext,
  dataDir?: string,
): Promise<ToolResult> {
  const cfg = ctx.config.get<OcrConfig>('document.ocr', {});
  const raw = String(args.path ?? '');
  const guard = await guardOcrFile(raw, OCR_EXTS, tctx, ctx.paths?.root ?? tctx.sandboxRoot, '图片');
  if (guard.error || !guard.file) return { ok: false, error: guard.error ?? '无效图片路径' };
  const modelDir = resolveOcrModelDir(cfg, dataDir);
  const installed = modelDir ? inspectOcrModels(modelDir).installed : false;
  const maxChars = clampChars(args.maxChars);
  const useBuiltin = cfg.engine !== 'external' && (cfg.engine === 'builtin' || installed);
  if (useBuiltin && modelDir && installed) return builtinImageOcr(modelDir, guard.file, raw, maxChars, cfg, tctx.signal);
  if (!cfg.command) return builtinMissingResult();
  return externalImageOcr(cfg, guard.file, raw, maxChars, tctx);
}

async function builtinPdfOcr(
  modelDir: string,
  file: string,
  raw: string,
  maxPages: number | undefined,
  maxChars: number,
  cfg: OcrConfig,
  signal?: AbortSignal,
): Promise<ToolResult> {
  try {
    const res = await runBuiltinOcr<BuiltinPdfRes>(
      modelDir,
      'pdf',
      await readFile(file),
      { maxPages, timeoutMs: Math.max(cfg.timeoutMs || 0, 120_000), idleMs: cfg.idleMs },
      signal,
    );
    const text = res.text.slice(0, maxChars);
    return {
      ok: true,
      data: {
        path: raw,
        pages: res.pages.map((p) => ({ page: p.page, text: p.text.slice(0, maxChars), lines: p.lines })),
        rendered: res.rendered,
        totalPages: res.totalPages,
        text,
        truncated: res.text.length > maxChars,
        engine: 'builtin-rapidocr',
      },
      evidence: [{ kind: 'content', label: `OCR PDF ${raw}`, value: text.slice(0, 500) }],
    };
  } catch (error) {
    return { ok: false, error: `PDF OCR 失败: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function handleOcrPdf(
  args: { path?: string; maxPages?: number; maxChars?: number },
  tctx: ToolContext,
  ctx: OcrPluginContext,
  dataDir?: string,
): Promise<ToolResult> {
  const cfg = ctx.config.get<OcrConfig>('document.ocr', {});
  const raw = String(args.path ?? '');
  const guard = await guardOcrFile(raw, new Set(['.pdf']), tctx, ctx.paths?.root ?? tctx.sandboxRoot, 'PDF');
  if (guard.error || !guard.file) return { ok: false, error: guard.error ?? '无效 PDF 路径' };
  const modelDir = resolveOcrModelDir(cfg, dataDir);
  const installed = modelDir ? inspectOcrModels(modelDir).installed : false;
  const maxChars = clampChars(args.maxChars);
  const useBuiltin = cfg.engine !== 'external' && (cfg.engine === 'builtin' || installed);
  if (useBuiltin && modelDir && installed) return builtinPdfOcr(modelDir, guard.file, raw, args.maxPages, maxChars, cfg, tctx.signal);
  if (!cfg.pdfCommand) {
    return {
      ok: false,
      error: '扫描版 PDF OCR 未配置：请设置 document.ocr.pdfCommand（PDF→图片渲染命令），或在设置页安装内置中文 OCR 模型',
    };
  }
  if (!cfg.command) return builtinMissingResult();
  return externalPdfOcr(cfg, guard.file, raw, args.maxPages, maxChars, tctx);
}

function ocrImageTool(ctx: OcrPluginContext, dataDir?: string): ToolDef {
  return {
    version: '2.1.0',
    permissions: ['workspace.read'],
    name: 'ocr_image',
    risk: 'low',
    costHint: 'medium',
    timeoutMs: 150_000,
    sideEffect: 'read',
    contentTrust: 'untrusted',
    limits: '图片 ≤ 20MB；默认使用内置 RapidOCR 中文模型（模型未安装且未配外部命令时返回 OCR 未配置提示）',
    output: '{path, text, chars, truncated, engine, lines?: [{text, confidence, box}]}',
    outputSchema: OCR_IMAGE_OUTPUT,
    description:
      '对沙箱内图片执行 OCR（默认可用内置 RapidOCR 中英文模型，返回带四点坐标的行级文本；也支持外部命令覆盖）。适合截图、扫描图与票据。',
    parameters: OCR_IMAGE_PARAMETERS,
    handler: (args: { path?: string; maxChars?: number }, tctx: ToolContext) => handleOcrImage(args, tctx, ctx, dataDir),
  };
}

function ocrPdfTool(ctx: OcrPluginContext, dataDir?: string): ToolDef {
  return {
    version: '2.1.0',
    permissions: ['workspace.read'],
    name: 'ocr_pdf',
    risk: 'low',
    costHint: 'medium',
    timeoutMs: 600_000,
    sideEffect: 'read',
    contentTrust: 'untrusted',
    output: '{path, pages: [{page, text}], text, rendered, truncated, engine}',
    outputSchema: OCR_PDF_OUTPUT,
    description:
      '扫描版 PDF 的 OCR 流水线：内置 RapidOCR 模型安装后无需外部命令直接栅格化逐页识别；亦兼容 document.ocr.pdfCommand + command 外部流水线。',
    parameters: OCR_PDF_PARAMETERS,
    handler: (args: { path?: string; maxPages?: number; maxChars?: number }, tctx: ToolContext) => handleOcrPdf(args, tctx, ctx, dataDir),
  };
}

export function registerOcrTools(ctx: OcrPluginContext, dataDir?: string): void {
  ctx.register({ kind: 'tool', tool: ocrImageTool(ctx, dataDir) });
  ctx.register({ kind: 'tool', tool: ocrPdfTool(ctx, dataDir) });
}
