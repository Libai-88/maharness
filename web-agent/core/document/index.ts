/**
 * 文件内容读取、常规 Office 生成、定点另存与 OCR（内置 RapidOCR + 外部命令兼容）。
 */
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { Plugin, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { isReadDeniedFor, resolveToolPath } from '../tools-fs/sdk';
import { registerDocumentTools } from './tools';
import { registerOcrTools } from './ocr-tools';
import { closeBuiltinOcr } from './ocr-host';
import { documentService } from './service';

export type { OcrConfig } from './ocr-host';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHARS = 40_000;
const MAX_TABLES = 20;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_CELLS = 2_000;
const MAX_PAGE_SELECTION = 200;

const READ_DOC_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '相对沙箱根的文件路径' },
    pages: {
      type: 'array',
      items: { type: 'integer', minimum: 1 },
      description: '可选：只解析指定页（1-based，如 [1,2,3]）',
    },
    maxChars: { type: 'integer', minimum: 500, maximum: MAX_CHARS },
    tables: { type: 'boolean', description: '是否提取表格（默认 true）' },
  },
  required: ['path'],
} satisfies Record<string, unknown>;

const READ_DOC_OUTPUT = {
  type: 'object',
  required: ['path', 'format', 'totalChars', 'truncated', 'text', 'tables', 'tableCount'],
  properties: {
    path: { type: 'string' },
    format: { type: 'string' },
    pages: { type: 'array' },
    totalChars: { type: 'integer' },
    truncated: { type: 'boolean' },
    text: { type: 'string' },
    tables: { type: 'array' },
    tableCount: { type: 'integer' },
    tableWarning: { type: 'string' },
  },
} satisfies Record<string, unknown>;

function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeTableRows(rows: string[][] = []): string[][] {
  let cells = 0;
  return rows.slice(0, MAX_TABLE_ROWS).map((row) =>
    row.map((cell) => {
      if (cells++ >= MAX_TABLE_CELLS) return '';
      return String(cell ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 2_000);
    }),
  );
}

type ReadDocArgs = { path?: string; pages?: number[]; maxChars?: number; tables?: boolean };

async function readDocumentPayload(raw: string, file: string, format: string, args: ReadDocArgs, tctx: ToolContext) {
  const maxChars = Math.min(MAX_CHARS, Math.max(500, Math.floor(Number(args.maxChars) || MAX_CHARS)));
  const pages = Array.isArray(args.pages)
    ? [...new Set(args.pages.map((page) => Math.trunc(Number(page))).filter((page) => page >= 1))].slice(0, MAX_PAGE_SELECTION)
    : undefined;
  try {
    const content = await documentService.read(await readFile(file), format.slice(1), { pages, limit: 200 }, tctx.signal);
    const text = normalizeText(
      content.blocks
        .filter((block) => block.type !== 'table')
        .map((block) => block.text)
        .join('\n\n'),
    );
    const tables =
      args.tables !== false
        ? content.blocks
            .filter((block) => block.rows?.length)
            .slice(0, MAX_TABLES)
            .map((block) => ({ ...(block.anchor.page ? { page: block.anchor.page } : {}), rows: normalizeTableRows(block.rows) }))
        : [];
    return {
      ok: true as const,
      data: {
        path: raw,
        format: format.slice(1),
        pages: pages?.length ? pages : undefined,
        totalChars: text.length,
        truncated: text.length > maxChars || content.nextOffset !== undefined,
        text: text.slice(0, maxChars),
        tables,
        tableCount: tables.length,
        version: content.version,
        nextOffset: content.nextOffset,
        warnings: content.warnings,
      },
    };
  } catch (error) {
    return { ok: false as const, error: `文档解析失败: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function readDocumentTool(rootDir: string): ToolDef {
  return {
    version: '2.0.0',
    permissions: ['workspace.read'],
    name: 'read_document',
    risk: 'low',
    costHint: 'medium',
    timeoutMs: 120_000,
    sideEffect: 'read',
    contentTrust: 'untrusted',
    limits: `PDF/DOCX ≤ ${MAX_BYTES / 1024 / 1024}MB；正文 ≤ ${MAX_CHARS} 字符；表格 ≤ ${MAX_TABLES} 个 / ${MAX_TABLE_ROWS} 行 / ${MAX_TABLE_CELLS} 单元格`,
    output: '{path, format, pages?, totalChars, truncated, text, tables: [{page?, rows}], tableCount}',
    outputSchema: READ_DOC_OUTPUT,
    description: '读取 PDF / DOCX 文档正文与表格（PDF 支持指定页范围）。用于论文、报告、合同等二进制文档；read_file 无法读取二进制文档。',
    parameters: READ_DOC_PARAMETERS,
    async handler(args: ReadDocArgs, tctx: ToolContext) {
      const raw = String(args.path ?? '').trim();
      if (!raw) return { ok: false, error: '缺少 path' };
      const format = extname(raw).toLowerCase();
      if (format !== '.pdf' && format !== '.docx') {
        return { ok: false, error: '当前文档插件仅支持 PDF / DOCX；文本文件请用 read_file' };
      }
      const file = resolveToolPath(tctx, raw);
      if (isReadDeniedFor(tctx, file, tctx.sandboxRoot, rootDir)) {
        return { ok: false, error: `拒绝读取: ${raw}（密钥与环境配置 .env、内部数据 data/ 不可读）` };
      }
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) return { ok: false, error: `文件不存在: ${raw}` };
      if (info.size > MAX_BYTES) return { ok: false, error: `文档过大（${info.size} > ${MAX_BYTES} 字节）` };
      return readDocumentPayload(raw, file, format, args, tctx);
    },
  };
}

export default {
  id: 'document',
  name: '文件处理',
  version: '0.1.0',
  onLoad(ctx) {
    registerDocumentTools(ctx);
    registerOcrTools(ctx, ctx.paths?.data);
    ctx.register({
      kind: 'persona',
      persona: {
        id: 'document-rules',
        name: '文档读取规则',
        description: '引导 PDF 等二进制文档使用 document 工具',
        priority: 4,
        content: [
          '文档读取规则：',
          '1. PDF/DOCX/XLSX/CSV/PPTX 使用 read_document_content，按 pages、offset、limit 或 blockId 读取；read_document 保留 PDF/DOCX 兼容调用；',
          '2. 创建文件用 create_document，修改既有普通内容用 patch_document；PDF 合并/重排/旋转/页码/英文水印用 edit_pdf_pages（另存新文件不覆盖原件）。先读取版本和原文，避开 editBlockReason 标出的段落。按 changes 和 skipped 报告实改与未改原因；没有产物路径时不要声称已生成文件。',
          '长篇 Markdown、Word 或演示文稿可选择 begin_document_draft 建稿、update_document_draft 分段保存、read_document_draft 按需检查，最后 finalize_document_draft 发布。内容块使用稳定 ID；重试保持 operationId 和参数一致。草稿是部分成果，不能宣称任务完成。',
          '3. 来源使用任务材料 ID、读取版本和内容块 ID 生成链接；仅 PDF 有原始页码，Office 均为内容预览；',
          '4. XLSX 公式为缓存值，修改后需要 Office 重算；域、修订、合并单元格和复杂对象不支持定点修改。提取失败或超限要如实说明；',
          '5. 图片或扫描版 PDF 文字用 ocr_image / ocr_pdf（内置 RapidOCR 模型安装后默认可直接识别并返回行坐标，亦兼容外部 document.ocr 命令）；OCR 不可用时如实说明并引导安装，不要假装读到了文字。',
        ].join('\n'),
      },
    });
    ctx.register({ kind: 'tool', tool: readDocumentTool(ctx.paths?.root ?? '') });
    ctx.logger.info('文件处理就绪：分页读取、Office 创建与定点另存、PDF 页面工具箱、内置/外部双引擎 OCR');
  },
  onUnload() {
    closeBuiltinOcr();
  },
} satisfies Plugin;
