/**
 * lsp_rename：基于 LSP prepareRename + rename 的跨文件重命名；默认 dry-run 仅返回计划，apply=true 才落盘。
 * 落盘严格限制在沙箱 root 内，跳过 root 外/受保护路径的文件并在结果中计数。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Plugin, ToolContext } from '../../kernel/plugin-api';
import type { LspClient } from './lsp';
import { isUnrestricted } from '../tools-fs/sdk';
import type { LspTargetFor } from './lsp-extra-ops';
import { applyTextEdits, collectWorkspaceEdits, prepareRenameRange, relativeInRoot, toZeroBased } from './lsp-extra-ops';

type RegisterContext = Parameters<NonNullable<Plugin['onLoad']>>[0];
type DeniedCheck = (absPath: string, sandboxRoot: string) => boolean;

const MAX_RENAME_FILES = 50;
const MAX_RENAME_EDITS = 500;

const RENAME_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['applied', 'newName', 'fileCount', 'totalEdits', 'files'],
  properties: {
    applied: { type: 'boolean' },
    newName: { type: 'string' },
    fileCount: { type: 'integer' },
    totalEdits: { type: 'integer' },
    skipped: { type: 'integer' },
    files: { type: 'array' },
  },
};

const RENAME_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '沙箱内文件路径' },
    line: { type: 'integer', minimum: 1, description: '1-based 行号' },
    character: { type: 'integer', minimum: 1, description: '1-based 列号' },
    newName: { type: 'string', description: '新符号名' },
    apply: { type: 'boolean', description: '是否实际落盘，默认 false（dry-run）' },
    server: { type: 'string', description: '可选：指定 codeIntel.lsp 中的 server 名' },
  },
  required: ['path', 'line', 'character', 'newName'],
};

const RENAME_DESCRIPTION =
  '通过 language server 重命名符号（prepareRename + rename）。默认 apply=false 仅返回将要修改的文件、处数与行号预览；apply=true 才会按 LSP TextEdit 实际写入并通知 server 同步。';

interface RenameArgs {
  path?: string;
  line?: number;
  character?: number;
  newName?: string;
  apply?: boolean;
  server?: string;
}

interface RenamePlanItem {
  file: string;
  abs: string;
  edits: number;
  changedLines: number[];
  nextText: string;
}

interface RenamePlan {
  skipped: number;
  totalEdits: number;
  files: RenamePlanItem[];
  targetRoot: string;
}

async function fetchRenameEdit(
  args: RenameArgs,
  tctx: ToolContext,
  targetFor: LspTargetFor,
): Promise<{ error: string } | { edit: unknown; target: { file: string; root: string; client: LspClient } }> {
  const target = targetFor(tctx, args.path, args.server);
  if ('error' in target) return { error: target.error };
  if (typeof args.newName !== 'string' || !args.newName.trim() || /[\r\n]/.test(args.newName)) {
    return { error: 'newName 必填且不能包含换行' };
  }
  const uri = await target.client.openDocument(target.file);
  const position = { line: toZeroBased(args.line), character: toZeroBased(args.character) };
  const prepared = prepareRenameRange(await target.client.call('textDocument/prepareRename', { textDocument: { uri }, position }));
  if (!prepared) return { error: '当前位置不支持重命名（language server 未返回可重命名范围）' };
  const edit = await target.client.call('textDocument/rename', { textDocument: { uri }, position, newName: args.newName.trim() });
  if (!edit) return { error: 'language server 未返回重命名编辑' };
  return { edit, target };
}

function buildPlanItem(
  abs: string,
  rel: string,
  edits: ReturnType<typeof collectWorkspaceEdits>['files'][number]['edits'],
): { item?: RenamePlanItem; error?: string } {
  const applied = applyTextEdits(readFileSync(abs, 'utf8'), edits);
  if (applied.error || applied.text === undefined) return { error: `${rel}: ${applied.error ?? '应用失败'}` };
  const lines = new Set(edits.map((one) => one.range.start.line + 1));
  return {
    item: { file: rel, abs, edits: edits.length, changedLines: [...lines].sort((a, b) => a - b), nextText: applied.text },
  };
}

async function buildRenamePlan(
  args: RenameArgs,
  tctx: ToolContext,
  targetFor: LspTargetFor,
  isDenied: DeniedCheck,
): Promise<{ error: string } | RenamePlan> {
  const fetched = await fetchRenameEdit(args, tctx, targetFor);
  if ('error' in fetched) return fetched;
  const { edit, target } = fetched;
  const collected = collectWorkspaceEdits(edit);
  const files: RenamePlanItem[] = [];
  let skipped = collected.skipped;
  let totalEdits = 0;
  for (const item of collected.files) {
    const mapped = relativeInRoot(target.client, target.root, item.uri);
    if (!mapped || !existsSync(mapped.abs) || (isDenied(mapped.abs, tctx.sandboxRoot) && !isUnrestricted(tctx))) {
      skipped++;
      continue;
    }
    if (files.length >= MAX_RENAME_FILES || totalEdits + item.edits.length > MAX_RENAME_EDITS) {
      return { error: '重命名变更过大，已拒绝（文件或编辑数超限）' };
    }
    const built = buildPlanItem(mapped.abs, mapped.rel, item.edits);
    if (built.error || !built.item) return { error: built.error ?? '应用失败' };
    files.push(built.item);
    totalEdits += item.edits.length;
  }
  if (!files.length) return { error: '重命名没有落在沙箱内可修改的文件上' };
  return { skipped, totalEdits, files, targetRoot: target.root };
}

function renameApproval(args: unknown) {
  const apply = (args as RenameArgs | undefined)?.apply === true;
  return apply ? { needsApproval: true, reason: 'lsp_rename 将跨文件写入重命名编辑' } : { needsApproval: false, reason: '' };
}

function registerRenameTool(ctx: RegisterContext, targetFor: LspTargetFor, isDenied: DeniedCheck): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'lsp_rename',
      risk: 'medium',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'write',
      assessApproval: renameApproval,
      output: '{applied, newName, fileCount, totalEdits, skipped, files: [{file, edits, changedLines}]}',
      outputSchema: RENAME_OUTPUT_SCHEMA,
      limits: `默认 dry-run 不改文件；apply=true 才落盘，受沙箱与受保护路径约束；最多 ${MAX_RENAME_FILES} 个文件 / ${MAX_RENAME_EDITS} 处编辑`,
      description: RENAME_DESCRIPTION,
      parameters: RENAME_PARAMETERS,
      async handler(args: RenameArgs, tctx: ToolContext) {
        try {
          const plan = await buildRenamePlan(args, tctx, targetFor, isDenied);
          if ('error' in plan) return { ok: false, error: plan.error };
          const files = plan.files.map((item) => ({ file: item.file, edits: item.edits, changedLines: item.changedLines }));
          if (args.apply !== true) {
            return {
              ok: true,
              data: {
                applied: false,
                newName: String(args.newName).trim(),
                fileCount: files.length,
                totalEdits: plan.totalEdits,
                skipped: plan.skipped,
                files,
              },
            };
          }
          for (const item of plan.files) writeFileSync(item.abs, item.nextText, 'utf8');
          const target = targetFor(tctx, args.path, args.server);
          if (!('error' in target)) {
            for (const item of plan.files) await target.client.refreshDocument(item.abs).catch(() => undefined);
          }
          return {
            ok: true,
            data: {
              applied: true,
              newName: String(args.newName).trim(),
              fileCount: files.length,
              totalEdits: plan.totalEdits,
              skipped: plan.skipped,
              files,
            },
          };
        } catch (err) {
          return { ok: false, error: `LSP rename 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

export { registerRenameTool };
