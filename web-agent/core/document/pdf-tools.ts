/**
 * core/document/pdf-tools.ts —— `edit_pdf_pages` 工具：PDF 合并/重排/抽取/删除/旋转/页码水印，另存新文件。
 *
 * 复用 documentService.editPdf 的 worker_threads 隔离执行，结果通过统一 publish 落盘到
 * outputs/<runId>/ 并登记产物；带版本栅栏，源文件在处理期间变化会拒绝交付。
 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { registerPdfTemplateTool } from './pdf-template-tools';
import { documentService } from './service';
import { hashBytes, inputFile, publish } from './io';
import type { PdfEditSpec } from './pdf-pages';

interface EditPdfArgs {
  operation: PdfEditSpec['operation'];
  paths: string[];
  ranges?: string[];
  pages?: string;
  order?: number[];
  degrees?: number;
  rotations?: { page: number; degrees: number }[];
  watermarkText?: string;
  pageNumbers?: boolean;
  version?: string;
  name?: string;
}

function buildSpec(args: EditPdfArgs): PdfEditSpec {
  return {
    operation: args.operation,
    ...(args.pages ? { pages: args.pages } : {}),
    ...(args.order ? { order: args.order } : {}),
    ...(args.degrees !== undefined ? { degrees: args.degrees } : {}),
    ...(args.rotations ? { rotations: args.rotations } : {}),
    ...(args.watermarkText ? { watermarkText: args.watermarkText } : {}),
    ...(args.pageNumbers ? { pageNumbers: true } : {}),
  };
}

function sourcesOf(inputs: { bytes: Buffer }[], paths: string[]) {
  return paths.map((path, index) => ({ path, version: hashBytes(inputs[index].bytes) }));
}

async function runEditPdf(args: EditPdfArgs, tctx: ToolContext, projectRoot: string) {
  if (args.operation !== 'merge' && args.paths.length !== 1) throw new Error('除 merge 外其它 PDF 页面操作只需要 1 个文件路径');
  const inputs = await Promise.all(args.paths.map((path) => inputFile(path, tctx, projectRoot)));
  for (const input of inputs) if (input.format !== 'pdf') throw new Error('edit_pdf_pages 只接受 PDF 文件');
  if (args.version && hashBytes(inputs[0].bytes) !== args.version) throw new Error('FILE_VERSION_CONFLICT：文件版本已变化，请重新读取');
  const result = await documentService.editPdf(
    inputs.map((input, index) => ({ bytes: input.bytes, pages: args.ranges?.[index] })),
    buildSpec(args),
    tctx.signal,
  );
  const current = await inputFile(args.paths[0], tctx, projectRoot);
  if (hashBytes(current.bytes) !== hashBytes(inputs[0].bytes)) throw new Error('FILE_VERSION_CONFLICT：处理期间源 PDF 发生变化');
  const sources = sourcesOf(inputs, args.paths);
  const name = args.name ?? args.paths[0].split(/[\\/]/).pop();
  return publish(result.bytes, 'pdf', name, tctx, sources, { pageCount: result.pageCount, operation: args.operation });
}

const EDIT_PDF_PARAMETERS = {
  type: 'object',
  properties: {
    operation: { type: 'string', enum: ['merge', 'reorder', 'extract', 'delete', 'rotate', 'watermark'] },
    paths: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } },
    ranges: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 200 } },
    pages: { type: 'string', maxLength: 400 },
    order: { type: 'array', maxItems: 5000, items: { type: 'integer', minimum: 1 } },
    degrees: { type: 'integer' },
    rotations: {
      type: 'array',
      maxItems: 5000,
      items: {
        type: 'object',
        properties: { page: { type: 'integer', minimum: 1 }, degrees: { type: 'integer' } },
        required: ['page', 'degrees'],
      },
    },
    watermarkText: { type: 'string', maxLength: 60 },
    pageNumbers: { type: 'boolean' },
    version: { type: 'string' },
    name: { type: 'string', maxLength: 120 },
  },
  required: ['operation', 'paths'],
};

export function registerPdfEditTool(ctx: PluginContext): void {
  registerPdfTemplateTool(ctx);
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'edit_pdf_pages',
      version: '1.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      risk: 'low',
      sideEffect: 'write',
      contentTrust: 'untrusted',
      timeoutMs: 125_000,
      outputSchema: {
        type: 'object',
        required: ['path', 'format', 'version', 'bytes'],
        properties: {
          path: { type: 'string' },
          format: { type: 'string' },
          version: { type: 'string' },
          bytes: { type: 'integer' },
          pageCount: { type: 'integer' },
          operation: { type: 'string' },
        },
      },
      description:
        'PDF 页面工具箱（另存新文件，不改原件）：operation=merge（paths 2–10 个 PDF 合并，ranges[i] 可指定第 i 个文件页范围如 "1-3,5"）、reorder（order 为 1-based 页序支持重复页，或 pages 范围）、extract（pages 抽取页范围）、delete（pages 删除页范围）、rotate（degrees 90/180/270/-90，pages 指定页）、watermark（watermarkText 英文/数字标识，pages 可选范围）以及 pageNumbers:true 加页码。单文件可传 version（SHA-256）做并发冲突保护。',
      parameters: EDIT_PDF_PARAMETERS,
      async handler(args: EditPdfArgs, tctx: ToolContext) {
        try {
          if (!Array.isArray(args?.paths) || args.paths.length < 1 || args.paths.length > 10)
            return { ok: false, error: 'paths 需要 1–10 个 PDF 路径' };
          return await runEditPdf(args, tctx, ctx.kernel.rootDir);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    },
  });
}
