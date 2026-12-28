/** 批量文档格式体检：对一组工作区文件做轻量结构与一致性校验，输出可审计报告。 */
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { isReadDeniedFor, resolveToolPath } from '../tools-fs/sdk';

export interface DocumentIssue {
  code: string;
  message: string;
}

export interface DocumentValidationItem {
  path: string;
  format: string;
  bytes: number;
  ok: boolean;
  issues: DocumentIssue[];
}

export interface DocumentValidationReport {
  checked: number;
  passed: number;
  failed: number;
  totalBytes: number;
  items: DocumentValidationItem[];
}

const MAX_FILES = 50;
const MAX_BYTES = 20 * 1024 * 1024;
const ZIP_FORMATS = new Set(['docx', 'xlsx', 'pptx']);

function textChecks(format: string, text: string): DocumentIssue[] {
  if (!text.trim()) return [{ code: 'EMPTY', message: '文件为空' }];
  if (text.includes('\u0000')) return [{ code: 'BINARY_IN_TEXT', message: '文本格式包含 NUL 字节' }];
  if (format === 'json') return jsonChecks(text);
  if (format === 'csv' || format === 'tsv') return tableChecks(format, text);
  return [];
}

function jsonChecks(text: string): DocumentIssue[] {
  try {
    JSON.parse(text);
    return [];
  } catch {
    return [{ code: 'INVALID_JSON', message: 'JSON 解析失败' }];
  }
}

function tableChecks(format: string, text: string): DocumentIssue[] {
  const delimiter = format === 'tsv' ? '\t' : ',';
  const widths = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => line.split(delimiter).length);
  if (widths.length < 2) return [];
  const first = widths[0];
  const mismatch = widths.findIndex((width) => width !== first);
  if (mismatch < 0) return [];
  return [{ code: 'COLUMN_MISMATCH', message: `第 ${mismatch + 1} 行列数与首行不一致（${widths[mismatch]} ≠ ${first}）` }];
}

function binaryChecks(format: string, bytes: Buffer): DocumentIssue[] {
  if (bytes.length === 0) return [{ code: 'EMPTY', message: '文件为空' }];
  if (ZIP_FORMATS.has(format) && !(bytes[0] === 0x50 && bytes[1] === 0x4b))
    return [{ code: 'BAD_MAGIC', message: `${format} 缺少 ZIP 文件头` }];
  if (format === 'pdf' && bytes.subarray(0, 5).toString('latin1') !== '%PDF-')
    return [{ code: 'BAD_MAGIC', message: 'PDF 缺少 %PDF- 文件头' }];
  return [];
}

export function validateDocumentBytes(path: string, bytes: Buffer): DocumentValidationItem {
  const format = extname(path).slice(1).toLowerCase();
  const binary = ZIP_FORMATS.has(format) || format === 'pdf';
  const issues = !format
    ? [{ code: 'MISSING_EXTENSION', message: '缺少扩展名，无法判断格式' }]
    : binary
      ? binaryChecks(format, bytes)
      : textChecks(format, bytes.toString('utf8'));
  return { path, format: format || 'unknown', bytes: bytes.length, ok: issues.length === 0, issues };
}

export function summarizeDocumentValidation(items: DocumentValidationItem[]): DocumentValidationReport {
  const passed = items.filter((item) => item.ok).length;
  return {
    checked: items.length,
    passed,
    failed: items.length - passed,
    totalBytes: items.reduce((sum, item) => sum + item.bytes, 0),
    items,
  };
}

async function inspectPath(path: string, tctx: ToolContext, projectRoot: string): Promise<DocumentValidationItem> {
  const file = resolveToolPath(tctx, path);
  if (isReadDeniedFor(tctx, file, tctx.sandboxRoot, projectRoot)) {
    return {
      path,
      format: extname(path).slice(1).toLowerCase() || 'unknown',
      bytes: 0,
      ok: false,
      issues: [{ code: 'DENIED_PATH', message: '拒绝读取受保护路径' }],
    };
  }
  const info = await stat(file);
  const format = extname(path).slice(1).toLowerCase() || 'unknown';
  if (!info.isFile()) return { path, format, bytes: 0, ok: false, issues: [{ code: 'NOT_FILE', message: '不是普通文件' }] };
  if (info.size > MAX_BYTES)
    return { path, format, bytes: info.size, ok: false, issues: [{ code: 'TOO_LARGE', message: '超过 20 MB 校验上限' }] };
  return validateDocumentBytes(path, await readFile(file));
}

export function registerDocumentBatchTools(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'validate_documents',
      version: '1.0.0',
      permissions: ['workspace.read'],
      risk: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      timeoutMs: 60_000,
      outputSchema: {
        type: 'object',
        properties: {
          checked: { type: 'integer' },
          passed: { type: 'integer' },
          failed: { type: 'integer' },
          totalBytes: { type: 'integer' },
          items: { type: 'array' },
        },
      },
      description: '批量校验文档格式与基本结构（扩展名、空文件、Office/PDF 文件头、JSON/CSV/TSV 一致性），输出逐文件体检报告',
      parameters: {
        type: 'object',
        properties: { paths: { type: 'array', minItems: 1, maxItems: MAX_FILES, items: { type: 'string' } } },
        required: ['paths'],
      },
      async handler(args: { paths: string[] }, tctx: ToolContext) {
        if (!Array.isArray(args?.paths) || args.paths.length < 1 || args.paths.length > MAX_FILES)
          return { ok: false, error: `paths 需要 1–${MAX_FILES} 个文件路径` };
        const items: DocumentValidationItem[] = [];
        for (const path of args.paths) {
          try {
            items.push(await inspectPath(path, tctx, ctx.kernel.rootDir));
          } catch (error) {
            items.push({
              path,
              format: extname(path).slice(1).toLowerCase() || 'unknown',
              bytes: 0,
              ok: false,
              issues: [{ code: 'READ_FAILED', message: error instanceof Error ? error.message : String(error) }],
            });
          }
        }
        return { ok: true, data: summarizeDocumentValidation(items) };
      },
    },
  });
}
