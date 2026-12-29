/**
 * core/document/pdf-template-tools.ts —— `pdf_template` 工具（pdfme 无头批量模板生成）。
 *
 * 字体安全边界：fontPath 只允许沙箱内 .ttf/.otf 文件或系统 Fonts 目录内的 .ttf/.otf 文件；
 * 未指定 fontPath 时只读查找本机系统 Fonts 目录常见中文字体（不下载、不复制进仓库）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { documentService } from './service';
import { publish } from './io';
import type { PdfTemplateRequest } from './pdf-template';

const LOCAL_FONT_CANDIDATES = ['NotoSansSC-VF.ttf', 'simhei.ttf', 'Deng.ttf', 'simkai.ttf', 'simfang.ttf'];

interface PdfTemplateArgs extends PdfTemplateRequest {
  fontPath?: string;
  name?: string;
}

function systemFontDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.WINDIR) dirs.push(join(process.env.WINDIR, 'Fonts'));
  if (process.platform === 'win32') dirs.push('C:\\Windows\\Fonts');
  dirs.push('/usr/share/fonts', '/usr/local/share/fonts');
  return [...new Set(dirs.map((d) => resolve(d)))];
}

function isInsideDir(dir: string, target: string): boolean {
  const rel = relative(dir, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function readFontFile(absPath: string): { fontData: Uint8Array; fontSource: string } {
  if (!/\.(ttf|otf)$/i.test(absPath)) throw new Error('fontPath 必须是 .ttf 或 .otf 单字体文件（不支持 .ttc 字体集合）');
  if (!existsSync(absPath)) throw new Error(`字体文件不存在：${absPath}`);
  const info = statSync(absPath);
  if (!info.isFile() || info.size < 1024 || info.size > 40 * 1024 * 1024) throw new Error('字体文件大小必须在 1 KB–40 MB 之间');
  return { fontData: new Uint8Array(readFileSync(absPath)), fontSource: basename(absPath) };
}

function resolveFont(args: PdfTemplateArgs, tctx: ToolContext): { fontData: Uint8Array; fontSource: string } {
  const sandboxRoot = resolve(tctx.sandboxRoot);
  const sysDirs = systemFontDirs();
  const requested = args.fontPath?.trim();
  if (requested) {
    if (!isAbsolute(requested)) {
      const abs = resolve(sandboxRoot, requested);
      if (!isInsideDir(sandboxRoot, abs)) throw new Error('fontPath 不能逃逸工作区沙箱');
      return readFontFile(abs);
    }
    const normalized = resolve(requested);
    if (!isInsideDir(sandboxRoot, normalized) && !sysDirs.some((dir) => isInsideDir(dir, normalized))) {
      throw new Error('fontPath 仅允许指向工作区沙箱内或系统字体目录（如 C:\\Windows\\Fonts）中的字体文件');
    }
    return readFontFile(normalized);
  }
  for (const dir of sysDirs) {
    for (const name of LOCAL_FONT_CANDIDATES) {
      const full = join(dir, name);
      if (existsSync(full)) return readFontFile(full);
    }
  }
  throw new Error('未在本机系统字体目录找到可用中文字体（.ttf/.otf），请通过 fontPath 指定本地字体路径；不会静默下载或输出豆腐块');
}

const OUTPUT_SCHEMA = {
  type: 'object',
  required: ['path', 'format', 'version', 'bytes', 'pages'],
  properties: {
    path: { type: 'string' },
    format: { type: 'string' },
    version: { type: 'string' },
    bytes: { type: 'integer' },
    pages: { type: 'integer' },
    inputCount: { type: 'integer' },
    mode: { type: 'string' },
    fontSource: { type: 'string' },
    durationMs: { type: 'integer' },
  },
};

async function runPdfTemplate(args: PdfTemplateArgs, tctx: ToolContext) {
  const font = resolveFont(args, tctx);
  const res = await documentService.renderPdfTemplate(args, font.fontData, tctx.signal);
  return publish(Buffer.from(res.bytes), 'pdf', args.name ?? 'template-report', tctx, [], {
    ...res.report,
    fontSource: font.fontSource,
  });
}

export function registerPdfTemplateTool(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'pdf_template',
      version: '1.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      risk: 'low',
      sideEffect: 'write',
      contentTrust: 'untrusted',
      timeoutMs: 125_000,
      outputSchema: OUTPUT_SCHEMA,
      description:
        '用 pdfme 无头批量生成模板 PDF：支持 report 模式（title/columns/rows 自动分页重复表头的专业表格报告）与 pages 模式（自定义 pdfme template + data 数组每条一页，用于发票/证书/标签等）。中文字体自动子集嵌入本机系统 .ttf 字体（可传 fontPath 指定沙箱内或系统字体目录的 .ttf/.otf），缺中文字形会明确报错而不是输出豆腐块，产物另存到 outputs/<runId>/。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['report', 'pages'], description: '默认根据是否传 columns/rows 自动判断' },
          title: { type: 'string', maxLength: 120 },
          subtitle: { type: 'string', maxLength: 200 },
          columns: { type: 'array', items: { type: 'string' }, description: 'report 模式：1–8 个表头列名' },
          rows: {
            type: 'array',
            items: { type: 'array', items: { type: ['string', 'number', 'boolean'] } },
            description: 'report 模式：二维行数据（每行长度等于 columns 长度）',
          },
          pageRows: { type: 'integer', minimum: 1, maximum: 40 },
          colWidths: { type: 'array', items: { type: 'number' } },
          template: { type: 'object', description: 'pages 模式：pdfme JSON 模板（basePdf + schemas，type 限 text/table/image）' },
          data: { type: 'array', items: { type: 'object' }, description: 'pages 模式：1–1000 条键值记录，每条生成一页' },
          fontPath: { type: 'string', maxLength: 300, description: '可选：沙箱内或系统字体目录中的 .ttf/.otf 字体路径' },
          name: { type: 'string', maxLength: 120 },
        },
      },
      handler: async (args: PdfTemplateArgs, tctx: ToolContext) => {
        try {
          return await runPdfTemplate(args ?? {}, tctx);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    },
  });
}
