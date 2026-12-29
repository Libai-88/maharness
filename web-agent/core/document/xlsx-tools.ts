/**
 * core/document/xlsx-recalc.ts —— `recalc_xlsx` 工具：XLSX 公式重算并另存副本（不覆盖原件）。
 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { documentService } from './service';
import { hashBytes, inputFile, publish } from './io';
import type { XlsxRecalcReport } from './xlsx-recalc';

interface RecalcArgs {
  path?: string;
  version?: string;
  name?: string;
}

function recalcSummary(report: XlsxRecalcReport): Record<string, unknown> {
  return {
    sheets: report.sheets,
    formulaCount: report.formulaCount,
    updated: report.updated,
    errorCount: report.errorCount,
    unsupportedCount: report.unsupportedCount,
    circularCount: report.circularCount,
    errors: report.errors,
    unsupported: report.unsupported,
    circular: report.circular,
  };
}

async function runRecalcXlsx(args: RecalcArgs, tctx: ToolContext, projectRoot: string) {
  const raw = String(args.path ?? '');
  const input = await inputFile(raw, tctx, projectRoot);
  if (input.format !== 'xlsx') throw new Error('recalc_xlsx 只接受 .xlsx 文件');
  if (args.version && hashBytes(input.bytes) !== args.version) throw new Error('FILE_VERSION_CONFLICT：文件版本已变化，请重新读取');
  const res = await documentService.recalcXlsx(input.bytes, tctx.signal);
  const current = await inputFile(raw, tctx, projectRoot);
  if (hashBytes(current.bytes) !== hashBytes(input.bytes)) throw new Error('FILE_VERSION_CONFLICT：重算期间源文件发生变化');
  const name =
    args.name ??
    raw
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.xlsx$/i, '') ??
    'recalc';
  return publish(Buffer.from(res.bytes), 'xlsx', name, tctx, [{ path: raw, version: hashBytes(input.bytes) }], {
    ...recalcSummary(res.report),
    durationMs: res.report.durationMs,
  });
}

export function registerXlsxRecalcTool(ctx: PluginContext): void {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'recalc_xlsx',
      version: '1.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      risk: 'low',
      sideEffect: 'write',
      contentTrust: 'untrusted',
      timeoutMs: 125_000,
      outputSchema: {
        type: 'object',
        required: ['path', 'format', 'version', 'bytes', 'formulaCount', 'updated'],
        properties: {
          path: { type: 'string' },
          format: { type: 'string' },
          version: { type: 'string' },
          bytes: { type: 'integer' },
          sheets: { type: 'integer' },
          formulaCount: { type: 'integer' },
          updated: { type: 'integer' },
          errorCount: { type: 'integer' },
          unsupportedCount: { type: 'integer' },
          circularCount: { type: 'integer' },
          errors: { type: 'array' },
          unsupported: { type: 'array' },
          circular: { type: 'array' },
          durationMs: { type: 'integer' },
        },
      },
      description:
        '重算 XLSX 工作簿公式缓存值并另存新文件（不改原件）：保留原公式，用本地引擎计算结果写回 <v> 缓存；未覆盖的函数/语法或循环引用不瞎写数值，如实返回 unsupportedCount/circularCount 并保留 fullCalcOnLoad 供 Office 打开时全量重算。可传 version 做并发冲突保护。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '沙箱内 .xlsx 文件路径' },
          version: { type: 'string', description: '可选：原文件 SHA-256 版本栅栏' },
          name: { type: 'string', maxLength: 120 },
        },
        required: ['path'],
      },
      handler: async (args: RecalcArgs, tctx: ToolContext) => {
        try {
          if (!args?.path || typeof args.path !== 'string') return { ok: false, error: '缺少 path' };
          return await runRecalcXlsx(args, tctx, ctx.kernel.rootDir);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    },
  });
}
