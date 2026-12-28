/**
 * LSP 高级只读操作：workspace/symbol 全库搜索、codeAction 列表、callHierarchy 调用层级。
 * 写操作（rename）拆在同目录 lsp-rename.ts，便于单测与审批隔离。
 */
import type { Plugin, ToolContext } from '../../kernel/plugin-api';
import { isUnrestricted } from '../tools-fs/sdk';
import type { LspRange, LspTargetFor } from './lsp-extra-ops';
import { callHierarchyRows, codeActionRows, kindName, relativeInRoot, toZeroBased, workspaceSymbolRows } from './lsp-extra-ops';
import { registerRenameTool } from './lsp-rename';

type RegisterContext = Parameters<NonNullable<Plugin['onLoad']>>[0];
type DeniedCheck = (absPath: string, sandboxRoot: string) => boolean;

const MAX_WORKSPACE_SYMBOLS = 200;
const MAX_CODE_ACTIONS = 100;
const MAX_CALL_ROWS = 100;

const CODE_ACTION_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['file', 'count', 'actions', 'truncated'],
  properties: { file: { type: 'string' }, count: { type: 'integer' }, truncated: { type: 'boolean' }, actions: { type: 'array' } },
};

const CODE_ACTION_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '沙箱内文件路径' },
    line: { type: 'integer', minimum: 1, description: '1-based 起始行' },
    character: { type: 'integer', minimum: 1, description: '1-based 起始列' },
    endLine: { type: 'integer', minimum: 1, description: '可选：1-based 结束行' },
    endCharacter: { type: 'integer', minimum: 1, description: '可选：1-based 结束列' },
    server: { type: 'string' },
  },
  required: ['path', 'line', 'character'],
};

const CALL_HIERARCHY_OUTPUT =
  '{root: {name, kind?, file, line, character}, direction, count, calls: [{name, kind?, detail?, file, line, character, callSites}], truncated}';

const CALL_HIERARCHY_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['direction', 'count', 'calls', 'truncated'],
  properties: {
    root: { type: 'object' },
    direction: { type: 'string' },
    count: { type: 'integer' },
    truncated: { type: 'boolean' },
    calls: { type: 'array' },
  },
};

const CALL_HIERARCHY_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    line: { type: 'integer', minimum: 1 },
    character: { type: 'integer', minimum: 1 },
    direction: { type: 'string', enum: ['incoming', 'outgoing'], description: 'incoming（默认）调用方 / outgoing 被调用方' },
    server: { type: 'string' },
  },
  required: ['path', 'line', 'character'],
};

function allowFor(tctx: ToolContext, isDenied: DeniedCheck): (abs: string) => boolean {
  return (abs: string) => !(isDenied(abs, tctx.sandboxRoot) && !isUnrestricted(tctx));
}

function resolveWorkspaceTarget(args: { path?: string; server?: string }, tctx: ToolContext, targetFor: LspTargetFor) {
  const path = String(args.path ?? '').trim();
  const server = String(args.server ?? '').trim();
  if (!path && !server) return { error: '请提供工作区内任一文件 path，或指定 server 名' };
  return targetFor(tctx, path || '.', server || undefined);
}

function registerWorkspaceSymbols(ctx: RegisterContext, targetFor: LspTargetFor, isDenied: DeniedCheck): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_workspace_symbols',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{query, count, symbols: [{name, kind?, container?, file, line, character}], truncated}',
      outputSchema: {
        type: 'object',
        required: ['query', 'count', 'symbols', 'truncated'],
        properties: { query: { type: 'string' }, count: { type: 'integer' }, truncated: { type: 'boolean' }, symbols: { type: 'array' } },
      },
      limits: `最多返回 ${MAX_WORKSPACE_SYMBOLS} 条；只保留工作区 root 内且未受保护的路径`,
      description:
        '通过 language server 在整个工作区按名称模糊搜索符号（workspace/symbol），返回文件与 1-based 位置。适合不知道文件位置的全局查找。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '符号名查询串（可为子串）' },
          path: { type: 'string', description: '可选：工作区内任一文件，用于选择 language server 与根目录' },
          server: { type: 'string', description: '可选：指定 codeIntel.lsp 中的 server 名（可省略 path）' },
        },
        required: ['query'],
      },
      async handler(args: { query?: string; path?: string; server?: string }, tctx: ToolContext) {
        const query = String(args.query ?? '').trim();
        if (!query) return { ok: false, error: 'query 必填' };
        const target = resolveWorkspaceTarget(args, tctx, targetFor);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const raw = await target.client.call('workspace/symbol', { query }, 30_000);
          const all = workspaceSymbolRows(raw, target.client, target.root, allowFor(tctx, isDenied));
          const symbols = all.slice(0, MAX_WORKSPACE_SYMBOLS);
          return { ok: true, data: { query, count: symbols.length, symbols, truncated: all.length > symbols.length } };
        } catch (err) {
          return { ok: false, error: `LSP workspace/symbol 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

function actionRange(line: number, character: number, endLine?: number, endCharacter?: number): LspRange {
  const start = { line: toZeroBased(line), character: toZeroBased(character) };
  const end =
    endLine === undefined
      ? { line: start.line, character: start.character + 1 }
      : { line: toZeroBased(endLine), character: toZeroBased(endCharacter ?? character) };
  return { start, end: end.line < start.line || (end.line === start.line && end.character < start.character) ? start : end };
}

function registerCodeActions(ctx: RegisterContext, targetFor: LspTargetFor): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_code_actions',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{file, count, actions: [{title, kind?, preferred, hasEdit, hasCommand, disabled}], truncated}',
      outputSchema: CODE_ACTION_OUTPUT_SCHEMA,
      limits: `最多返回 ${MAX_CODE_ACTIONS} 条；只列出动作，不执行编辑`,
      description:
        '列出 language server 在指定范围提供的代码动作（quickfix/refactor 等，textDocument/codeAction）。只读，便于判断有哪些可用的自动修复或重构。',
      parameters: CODE_ACTION_PARAMETERS,
      async handler(
        args: { path?: string; line?: number; character?: number; endLine?: number; endCharacter?: number; server?: string },
        tctx: ToolContext,
      ) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const uri = await target.client.openDocument(target.file);
          const range = actionRange(
            Number(args.line),
            Number(args.character),
            args.endLine === undefined ? undefined : Number(args.endLine),
            args.endCharacter === undefined ? undefined : Number(args.endCharacter),
          );
          const raw = await target.client.call('textDocument/codeAction', {
            textDocument: { uri },
            range,
            context: { diagnostics: [] },
          });
          const all = codeActionRows(raw);
          const actions = all.slice(0, MAX_CODE_ACTIONS);
          const mapped = relativeInRoot(target.client, target.root, uri);
          return {
            ok: true,
            data: { file: mapped?.rel ?? target.file, count: actions.length, actions, truncated: all.length > actions.length },
          };
        } catch (err) {
          return { ok: false, error: `LSP codeAction 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

type RawCallItem = { name?: string; kind?: number; detail?: string; uri?: string; range?: LspRange; selectionRange?: LspRange };

function registerCallHierarchy(ctx: RegisterContext, targetFor: LspTargetFor, isDenied: DeniedCheck): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_call_hierarchy',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: CALL_HIERARCHY_OUTPUT,
      outputSchema: CALL_HIERARCHY_OUTPUT_SCHEMA,
      limits: `最多返回 ${MAX_CALL_ROWS} 条调用方/被调用方；仅工作区 root 内路径`,
      description:
        '通过 language server 查询符号的调用层级：direction=incoming 查谁调用了它，outgoing 查它调用了谁（prepareCallHierarchy + incomingCalls/outgoingCalls）。',
      parameters: CALL_HIERARCHY_PARAMETERS,
      async handler(args: { path?: string; line?: number; character?: number; direction?: string; server?: string }, tctx: ToolContext) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        const direction = args.direction === 'outgoing' ? 'outgoing' : 'incoming';
        try {
          const uri = await target.client.openDocument(target.file);
          const position = { line: toZeroBased(args.line), character: toZeroBased(args.character) };
          const prepared = await target.client.call('textDocument/prepareCallHierarchy', { textDocument: { uri }, position });
          const first = Array.isArray(prepared) ? (prepared[0] as RawCallItem | undefined) : undefined;
          if (!first) return { ok: false, error: '当前位置没有可用的调用层级信息' };
          const raw = await target.client.call(
            direction === 'incoming' ? 'callHierarchy/incomingCalls' : 'callHierarchy/outgoingCalls',
            { item: first },
            30_000,
          );
          const all = callHierarchyRows(raw, direction, target.client, target.root, allowFor(tctx, isDenied));
          const calls = all.slice(0, MAX_CALL_ROWS);
          const rootRange = first.selectionRange ?? first.range;
          return {
            ok: true,
            data: {
              root: {
                name: String(first.name ?? ''),
                ...(kindName(first.kind) ? { kind: kindName(first.kind) } : {}),
                file: relativeInRoot(target.client, target.root, uri)?.rel ?? target.file,
                line: (rootRange?.start.line ?? 0) + 1,
                character: (rootRange?.start.character ?? 0) + 1,
              },
              direction,
              count: calls.length,
              calls,
              truncated: all.length > calls.length,
            },
          };
        } catch (err) {
          return { ok: false, error: `LSP callHierarchy 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

export function registerLspAdvancedTools(ctx: RegisterContext, targetFor: LspTargetFor, isDenied: DeniedCheck): void {
  registerWorkspaceSymbols(ctx, targetFor, isDenied);
  registerCodeActions(ctx, targetFor);
  registerCallHierarchy(ctx, targetFor, isDenied);
  registerRenameTool(ctx, targetFor, isDenied);
}
