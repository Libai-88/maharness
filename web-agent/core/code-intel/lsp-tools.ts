/** 代码智能的 LSP 工具注册：definition / references / symbols / hover / diagnostics。 */
import { existsSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { Plugin, ToolContext } from '../../kernel/plugin-api';
import { isUnrestricted, resolveToolPath } from '../tools-fs/sdk';
import type { LspClient, LspLocation } from './lsp';
import { registerLspAdvancedTools } from './lsp-advanced';

type RegisterContext = Parameters<NonNullable<Plugin['onLoad']>>[0];
type ClientFor = (file: string, tctx: ToolContext, server?: string) => { client: LspClient; root: string } | undefined;
type LspTarget = { file: string; root: string; client: LspClient } | { error: string };
type DeniedCheck = (absPath: string, sandboxRoot: string) => boolean;

function makeTarget(lspClientFor: ClientFor, isDenied: DeniedCheck) {
  return (tctx: ToolContext, input?: string, server?: string): LspTarget => {
    const file = resolveToolPath(tctx, String(input ?? ''));
    if (!existsSync(file)) return { error: `文件不存在: ${input}` };
    if (isDenied(file, tctx.sandboxRoot) && !isUnrestricted(tctx)) return { error: '拒绝读取受保护路径' };
    const picked = lspClientFor(file, tctx, server);
    if (!picked) return { error: '没有匹配的 language server；请在 config.json 配置 codeIntel.lsp' };
    return { file, ...picked };
  };
}

function fileOf(target: { root: string; client: LspClient }, uri: string): string {
  return relative(target.root, target.client.pathOf(uri)).split(sep).join('/');
}

function locationRows(target: { root: string; client: LspClient }, locations: LspLocation[]) {
  return locations
    .map((loc) => ({
      file: fileOf(target, loc.uri),
      line: loc.range.start.line + 1,
      character: loc.range.start.character + 1,
    }))
    .filter((loc) => !loc.file.startsWith('..'));
}

function registerDefinition(ctx: RegisterContext, targetFor: ReturnType<typeof makeTarget>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_definition',
      risk: 'low',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{definitions: [{file, line, character}], count}',
      outputSchema: {
        type: 'object',
        required: ['count', 'definitions'],
        properties: { count: { type: 'integer' }, definitions: { type: 'array' } },
      },
      description: '通过已配置的 language server 查找符号定义（精确跳转，优于文本搜索）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '沙箱内文件路径' },
          line: { type: 'integer', minimum: 1, description: '1-based 行号' },
          character: { type: 'integer', minimum: 1, description: '1-based 列号' },
          server: { type: 'string', description: '可选：指定 codeIntel.lsp 中的 server 名' },
        },
        required: ['path', 'line', 'character'],
      },
      async handler(args: { path?: string; line?: number; character?: number; server?: string }, tctx: ToolContext) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const locations = await target.client.definition(
            target.file,
            Math.max(0, Number(args.line) - 1),
            Math.max(0, Number(args.character) - 1),
          );
          const definitions = locationRows(target, locations);
          return { ok: true, data: { count: definitions.length, definitions } };
        } catch (err) {
          return { ok: false, error: `LSP definition 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

function registerReferences(ctx: RegisterContext, targetFor: ReturnType<typeof makeTarget>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_references',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{file, count, references: [{file, line, character}], truncated}',
      outputSchema: {
        type: 'object',
        required: ['file', 'count', 'references', 'truncated'],
        properties: { file: { type: 'string' }, count: { type: 'integer' }, truncated: { type: 'boolean' }, references: { type: 'array' } },
      },
      description: '通过 language server 查找符号的所有引用位置（精确调用点，优于文本 grep）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '沙箱内文件路径' },
          line: { type: 'integer', minimum: 1, description: '1-based 行号' },
          character: { type: 'integer', minimum: 1, description: '1-based 列号' },
          includeDeclaration: { type: 'boolean', description: '是否包含声明处，默认 true' },
          server: { type: 'string' },
        },
        required: ['path', 'line', 'character'],
      },
      async handler(
        args: { path?: string; line?: number; character?: number; includeDeclaration?: boolean; server?: string },
        tctx: ToolContext,
      ) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const raw = await target.client.references(
            target.file,
            Math.max(0, Number(args.line) - 1),
            Math.max(0, Number(args.character) - 1),
            args.includeDeclaration !== false,
          );
          const all = locationRows(target, raw);
          const references = all.slice(0, 200);
          return {
            ok: true,
            data: { file: fileOf(target, target.file), count: references.length, references, truncated: all.length > references.length },
          };
        } catch (err) {
          return { ok: false, error: `LSP references 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

function registerSymbols(ctx: RegisterContext, targetFor: ReturnType<typeof makeTarget>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_symbols',
      risk: 'low',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{file, count, symbols: [{name, kind, line, character, endLine, endCharacter, depth, detail?}], truncated}',
      outputSchema: {
        type: 'object',
        required: ['file', 'count', 'symbols', 'truncated'],
        properties: { file: { type: 'string' }, count: { type: 'integer' }, truncated: { type: 'boolean' }, symbols: { type: 'array' } },
      },
      description: '列出文件内的符号大纲（类/函数/变量/方法，保留嵌套层级），用于快速理解代码结构。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '沙箱内文件路径' },
          server: { type: 'string', description: '可选：指定 codeIntel.lsp 中的 server 名' },
        },
        required: ['path'],
      },
      async handler(args: { path?: string; server?: string }, tctx: ToolContext) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const raw = await target.client.documentSymbols(target.file);
          const symbols = raw.slice(0, 200).map((symbol) => ({
            ...symbol,
            line: symbol.line + 1,
            character: symbol.character + 1,
            endLine: symbol.endLine + 1,
            endCharacter: symbol.endCharacter + 1,
          }));
          return {
            ok: true,
            data: {
              file: fileOf(target, target.file),
              count: symbols.length,
              symbols,
              truncated: raw.length > symbols.length,
            },
          };
        } catch (err) {
          return { ok: false, error: `LSP symbols 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

function registerHover(ctx: RegisterContext, targetFor: ReturnType<typeof makeTarget>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_hover',
      risk: 'low',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{text, truncated}',
      outputSchema: {
        type: 'object',
        required: ['text', 'truncated'],
        properties: { text: { type: 'string' }, truncated: { type: 'boolean' } },
      },
      description: '通过 language server 获取光标位置的类型/文档悬停信息。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          line: { type: 'integer', minimum: 1 },
          character: { type: 'integer', minimum: 1 },
          server: { type: 'string' },
        },
        required: ['path', 'line', 'character'],
      },
      async handler(args: { path?: string; line?: number; character?: number; server?: string }, tctx: ToolContext) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const text = await target.client.hover(target.file, Math.max(0, Number(args.line) - 1), Math.max(0, Number(args.character) - 1));
          return { ok: true, data: { text: text.slice(0, 8_000), truncated: text.length > 8_000 } };
        } catch (err) {
          return { ok: false, error: `LSP hover 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

function registerDiagnostics(ctx: RegisterContext, targetFor: ReturnType<typeof makeTarget>): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'lsp_diagnostics',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 60_000,
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{file, diagnostics: [{line, character, severity, message}], count}',
      outputSchema: {
        type: 'object',
        required: ['file', 'count', 'diagnostics'],
        properties: { file: { type: 'string' }, count: { type: 'integer' }, diagnostics: { type: 'array' } },
      },
      description: '读取 language server 对单个文件发布的诊断（需要 server 支持 publishDiagnostics）。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, server: { type: 'string' } },
        required: ['path'],
      },
      async handler(args: { path?: string; server?: string }, tctx: ToolContext) {
        const target = targetFor(tctx, args.path, args.server);
        if ('error' in target) return { ok: false, error: target.error };
        try {
          const raw = await target.client.diagnostics(target.file);
          const severity = ['unknown', 'error', 'warning', 'info', 'hint'] as const;
          const diagnostics = raw.map((item) => ({
            line: item.range.start.line + 1,
            character: item.range.start.character + 1,
            severity: severity[Math.max(0, Math.min(4, Number(item.severity) || 0))],
            message: item.message,
          }));
          return {
            ok: true,
            data: { file: fileOf(target, target.file), count: diagnostics.length, diagnostics },
          };
        } catch (err) {
          return { ok: false, error: `LSP diagnostics 失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    },
  });
}

export function registerLspTools(ctx: RegisterContext, lspClientFor: ClientFor, isDenied: DeniedCheck): void {
  const targetFor = makeTarget(lspClientFor, isDenied);
  registerDefinition(ctx, targetFor);
  registerReferences(ctx, targetFor);
  registerSymbols(ctx, targetFor);
  registerHover(ctx, targetFor);
  registerDiagnostics(ctx, targetFor);
  registerLspAdvancedTools(ctx, targetFor, isDenied);
}
