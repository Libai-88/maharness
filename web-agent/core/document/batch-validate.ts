/** 批量文档格式体检：基础魔数/JSON/CSV 引号列数 + Markdown/Office 深度结构校验（worker 隔离），输出可审计报告。 */
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { isReadDeniedFor, resolveToolPath } from '../tools-fs/sdk';
import { csvRows } from './csv';
import { workerJob } from './service';
import {
  normalizeValidateOptions,
  sectionsStructureChecks,
  type DeepValidateOptions,
  type TextSection,
  type ValidationIssue,
} from './validate-rules';

export type DocumentIssue = ValidationIssue;

export interface DocumentValidationItem {
  path: string;
  format: string;
  bytes: number;
  ok: boolean;
  issues: DocumentIssue[];
  warnings: DocumentIssue[];
}

export interface DocumentValidationReport {
  checked: number;
  passed: number;
  failed: number;
  warningCount: number;
  totalBytes: number;
  items: DocumentValidationItem[];
}

const MAX_FILES = 50;
const MAX_BYTES = 20 * 1024 * 1024;
const ZIP_FORMATS = new Set(['docx', 'xlsx', 'pptx']);

function tableChecks(format: string, text: string): DocumentIssue[] {
  const delimiter = format === 'tsv' ? '\t' : ',';
  let rows: string[][];
  try {
    rows = csvRows(text.replace(/^\uFEFF/, ''), delimiter).filter((row) => row.some((cell) => cell.trim().length > 0));
  } catch {
    return [{ code: 'CSV_UNCLOSED_QUOTE', message: `${format.toUpperCase()} 存在未闭合的引号` }];
  }
  if (rows.length < 2) return [];
  const first = rows[0].length;
  const mismatch = rows.findIndex((row) => row.length !== first);
  if (mismatch < 0) return [];
  return [{ code: 'COLUMN_MISMATCH', message: `第 ${mismatch + 1} 个非空行列数与首行不一致（${rows[mismatch].length} ≠ ${first}）` }];
}

function markdownHeadings(text: string): TextSection[] {
  return text
    .split(/\r?\n/)
    .map((line) => /^(#{1,6})\s+(.+?)\s*#*$/.exec(line))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => ({ text: match[2], level: match[1].length }));
}

function textChecks(format: string, text: string, options: DeepValidateOptions): { issues: DocumentIssue[]; warnings: DocumentIssue[] } {
  if (!text.trim()) return { issues: [{ code: 'EMPTY', message: '文件为空' }], warnings: [] };
  if (text.includes('\u0000')) return { issues: [{ code: 'BINARY_IN_TEXT', message: '文本格式包含 NUL 字节' }], warnings: [] };
  if (format === 'json') return { issues: jsonChecks(text), warnings: [] };
  if (format === 'csv' || format === 'tsv') return { issues: tableChecks(format, text), warnings: [] };
  if (format === 'md' || format === 'txt') {
    const lines = text
      .split(/\r?\n/)
      .slice(0, 20_000)
      .map((line) => ({ text: line }));
    const headings = format === 'md' ? markdownHeadings(text) : [];
    return sectionsStructureChecks(lines, headings, options, true);
  }
  return { issues: [], warnings: [] };
}

function jsonChecks(text: string): DocumentIssue[] {
  try {
    JSON.parse(text);
    return [];
  } catch {
    return [{ code: 'INVALID_JSON', message: 'JSON 解析失败' }];
  }
}

function binaryChecks(format: string, bytes: Buffer): DocumentIssue[] {
  if (bytes.length === 0) return [{ code: 'EMPTY', message: '文件为空' }];
  if (ZIP_FORMATS.has(format) && !(bytes[0] === 0x50 && bytes[1] === 0x4b))
    return [{ code: 'BAD_MAGIC', message: `${format} 缺少 ZIP 文件头` }];
  if (format === 'pdf' && bytes.subarray(0, 5).toString('latin1') !== '%PDF-')
    return [{ code: 'BAD_MAGIC', message: 'PDF 缺少 %PDF- 文件头' }];
  return [];
}

function makeItem(path: string, bytes: number, issues: DocumentIssue[], warnings: DocumentIssue[] = []): DocumentValidationItem {
  const format = extname(path).slice(1).toLowerCase() || 'unknown';
  return { path, format, bytes, ok: issues.length === 0, issues, warnings };
}

export function validateDocumentBytes(path: string, bytes: Buffer, options: DeepValidateOptions = {}): DocumentValidationItem {
  const format = extname(path).slice(1).toLowerCase();
  if (!format) return makeItem(path, bytes.length, [{ code: 'MISSING_EXTENSION', message: '缺少扩展名，无法判断格式' }]);
  if (ZIP_FORMATS.has(format) || format === 'pdf') return makeItem(path, bytes.length, binaryChecks(format, bytes));
  const checked = textChecks(format, bytes.toString('utf8'), options);
  return makeItem(path, bytes.length, checked.issues, checked.warnings);
}

export async function validateDocumentFull(
  path: string,
  bytes: Buffer,
  options: DeepValidateOptions = {},
): Promise<DocumentValidationItem> {
  const base = validateDocumentBytes(path, bytes, options);
  if ((base.format !== 'docx' && base.format !== 'xlsx') || base.issues.some((issue) => issue.code === 'BAD_MAGIC')) return base;
  try {
    const deep = await workerJob<{ issues: ValidationIssue[]; warnings: ValidationIssue[] }>(
      { action: 'validate-office', bytes, format: base.format, options },
      undefined,
    );
    return makeItem(path, bytes.length, [...base.issues, ...deep.issues], [...base.warnings, ...deep.warnings]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return makeItem(
      path,
      bytes.length,
      [...base.issues, { code: 'DEEP_CHECK_FAILED', message: `深度体检未完成：${message}` }],
      base.warnings,
    );
  }
}

export function summarizeDocumentValidation(items: DocumentValidationItem[]): DocumentValidationReport {
  const passed = items.filter((item) => item.ok).length;
  return {
    checked: items.length,
    passed,
    failed: items.length - passed,
    warningCount: items.reduce((sum, item) => sum + (item.warnings?.length ?? 0), 0),
    totalBytes: items.reduce((sum, item) => sum + item.bytes, 0),
    items,
  };
}

async function inspectPath(
  path: string,
  tctx: ToolContext,
  projectRoot: string,
  options: DeepValidateOptions,
): Promise<DocumentValidationItem> {
  const file = resolveToolPath(tctx, path);
  if (isReadDeniedFor(tctx, file, tctx.sandboxRoot, projectRoot))
    return makeItem(path, 0, [{ code: 'DENIED_PATH', message: '拒绝读取受保护路径' }]);
  const info = await stat(file);
  const format = extname(path).slice(1).toLowerCase() || 'unknown';
  if (!info.isFile()) return makeItem(path, 0, [{ code: 'NOT_FILE', message: `不是普通文件（${format}）` }]);
  if (info.size > MAX_BYTES) return makeItem(path, info.size, [{ code: 'TOO_LARGE', message: '超过 20 MB 校验上限' }]);
  return validateDocumentFull(path, await readFile(file), options);
}

async function runBatch(paths: string[], options: DeepValidateOptions, ctx: PluginContext, tctx: ToolContext) {
  const items: DocumentValidationItem[] = [];
  for (const path of paths) {
    try {
      items.push(await inspectPath(path, tctx, ctx.kernel.rootDir, options));
    } catch (error) {
      items.push(makeItem(path, 0, [{ code: 'READ_FAILED', message: error instanceof Error ? error.message : String(error) }]));
    }
  }
  return { ok: true as const, data: summarizeDocumentValidation(items) };
}

const BATCH_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    checked: { type: 'integer' },
    passed: { type: 'integer' },
    failed: { type: 'integer' },
    warningCount: { type: 'integer' },
    totalBytes: { type: 'integer' },
    items: { type: 'array' },
  },
};

const BATCH_PARAMETERS = {
  type: 'object',
  properties: {
    paths: { type: 'array', minItems: 1, maxItems: MAX_FILES, items: { type: 'string' } },
    requiredSections: {
      type: 'array',
      maxItems: 50,
      items: { type: 'string', maxLength: 80 },
      description: '必须存在的章节标题关键词',
    },
    placeholderPatterns: {
      type: 'array',
      maxItems: 10,
      items: { type: 'string', maxLength: 80 },
      description: '追加自定义占位符正则',
    },
    checkPlaceholders: { type: 'boolean', description: '默认 true，传 false 关闭默认占位符检查' },
    checkReferences: { type: 'boolean', description: '检查参考文献编号连续性（存在“参考文献/References”标题时默认也会检查）' },
  },
  required: ['paths'],
};

interface BatchArgs {
  paths?: string[];
  requiredSections?: string[];
  placeholderPatterns?: string[];
  checkPlaceholders?: boolean;
  checkReferences?: boolean;
}

async function handleBatch(args: BatchArgs, ctx: PluginContext, tctx: ToolContext) {
  if (!Array.isArray(args?.paths) || args.paths.length < 1 || args.paths.length > MAX_FILES)
    return { ok: false, error: `paths 需要 1–${MAX_FILES} 个文件路径` };
  try {
    const options = normalizeValidateOptions(args);
    return await runBatch(args.paths, options, ctx, tctx);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function registerDocumentBatchTools(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'validate_documents',
      version: '1.1.0',
      permissions: ['workspace.read'],
      risk: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      timeoutMs: 120_000,
      outputSchema: BATCH_OUTPUT_SCHEMA,
      description:
        '批量深度体检文档（最多 50 个，单文件 ≤20MB）：文件头与真实 OOXML ZIP/XML 结构、JSON、CSV/TSV 引号与列数、Markdown/Word 标题跳级、占位符残留、必需章节标题缺失；另在 warnings 报告未处理批注、未接受修订、表格列不一致、公式错误缓存、空工作表与参考文献缺号。',
      parameters: BATCH_PARAMETERS,
      handler: (args: BatchArgs, tctx: ToolContext) => handleBatch(args, ctx, tctx),
    },
  });
}
