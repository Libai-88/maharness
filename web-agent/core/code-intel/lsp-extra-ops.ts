/**
 * LSP 高级操作的纯请求/数据整形工具：workspace/symbol、codeAction、rename 的 WorkspaceEdit 收集与文本应用、callHierarchy。
 * 不直接注册工具、不做 I/O 以外的策略决策；策略（沙箱、审批）在 lsp-advanced.ts。
 */
import { relative, sep } from 'node:path';
import type { ToolContext } from '../../kernel/plugin-api';
import type { LspClient } from './lsp';

type LspTarget = { file: string; root: string; client: LspClient } | { error: string };
export type LspTargetFor = (tctx: ToolContext, input?: string, server?: string) => LspTarget;

interface LspPos {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPos;
  end: LspPos;
}

interface LspTextEdit {
  range: LspRange;
  newText: string;
}

const SYMBOL_KINDS: Record<number, string> = {
  1: 'File',
  2: 'Module',
  3: 'Namespace',
  4: 'Package',
  5: 'Class',
  6: 'Method',
  7: 'Property',
  8: 'Field',
  9: 'Constructor',
  10: 'Enum',
  11: 'Interface',
  12: 'Function',
  13: 'Variable',
  14: 'Constant',
  15: 'String',
  16: 'Number',
  17: 'Boolean',
  18: 'Array',
  19: 'Object',
  20: 'Key',
  21: 'Null',
  22: 'EnumMember',
  23: 'Struct',
  24: 'Event',
  25: 'Operator',
  26: 'TypeParameter',
};

export function kindName(kind: unknown): string | undefined {
  return typeof kind === 'number' ? SYMBOL_KINDS[kind] : undefined;
}

/** 把 URI 映射为相对 workspace root 的 posix 路径；root 外或非法 URI 返回空串。 */
export function relativeInRoot(client: LspClient, root: string, uri: string): { rel: string; abs: string } | undefined {
  try {
    const abs = client.pathOf(uri);
    const rel = relative(root, abs);
    if (!rel || rel.startsWith('..')) return undefined;
    return { rel: rel.split(sep).join('/'), abs };
  } catch {
    return undefined;
  }
}

/** 原始 LSP 数值（已是 0-based）做非负整数钳制。 */
function rawIndex(value: unknown): number {
  return Math.max(0, Math.floor(Number(value) || 0));
}

/** 工具参数的 1-based 行列转换为 LSP 0-based。 */
export function toZeroBased(value: unknown): number {
  return Math.max(0, Math.floor(Number(value) || 0) - 1);
}

function normalizeRange(raw: LspRange | undefined): LspRange | undefined {
  if (!raw?.start || !raw?.end) return undefined;
  return {
    start: { line: rawIndex(raw.start.line), character: rawIndex(raw.start.character) },
    end: { line: rawIndex(raw.end.line), character: rawIndex(raw.end.character) },
  };
}

type RawSymbol = {
  name?: string;
  kind?: number;
  containerName?: string;
  location?: { uri?: string; range?: LspRange; targetRange?: LspRange } | Array<{ uri?: string; range?: LspRange; targetRange?: LspRange }>;
};

export function workspaceSymbolRows(
  raw: unknown,
  client: LspClient,
  root: string,
  allow?: (abs: string) => boolean,
): Array<{ name: string; kind?: string; container?: string; file: string; line: number; character: number }> {
  if (!Array.isArray(raw)) return [];
  const rows: Array<{ name: string; kind?: string; container?: string; file: string; line: number; character: number }> = [];
  for (const entry of raw) {
    const item = entry as RawSymbol;
    const loc = Array.isArray(item.location) ? item.location[0] : item.location;
    if (!loc?.uri) continue;
    const mapped = relativeInRoot(client, root, loc.uri);
    if (!mapped || (allow && !allow(mapped.abs))) continue;
    const range = normalizeRange(loc.range ?? loc.targetRange);
    rows.push({
      name: String(item.name ?? ''),
      ...(kindName(item.kind) ? { kind: kindName(item.kind)! } : {}),
      ...(item.containerName ? { container: item.containerName } : {}),
      file: mapped.rel,
      line: (range?.start.line ?? 0) + 1,
      character: (range?.start.character ?? 0) + 1,
    });
  }
  return rows;
}

type RawCodeAction = {
  title?: string;
  kind?: string;
  isPreferred?: boolean;
  edit?: unknown;
  command?: unknown;
  disabled?: unknown;
  data?: unknown;
};

export function codeActionRows(raw: unknown): Array<{
  title: string;
  kind?: string;
  preferred: boolean;
  hasEdit: boolean;
  hasCommand: boolean;
  disabled: boolean;
}> {
  if (!Array.isArray(raw)) return [];
  const rows: Array<{ title: string; kind?: string; preferred: boolean; hasEdit: boolean; hasCommand: boolean; disabled: boolean }> = [];
  for (const entry of raw) {
    const item = entry as RawCodeAction;
    if (!item || typeof item.title !== 'string') continue;
    rows.push({
      title: item.title,
      ...(typeof item.kind === 'string' ? { kind: item.kind } : {}),
      preferred: item.isPreferred === true,
      hasEdit: !!item.edit,
      hasCommand: item.command !== undefined,
      disabled: item.disabled !== undefined,
    });
  }
  return rows;
}

export function prepareRenameRange(raw: unknown): { range: LspRange; placeholder?: string } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as { range?: LspRange; placeholder?: string; defaultBehavior?: boolean } & Partial<LspRange>;
  const range = normalizeRange(obj.range ?? (obj.start && obj.end ? (obj as LspRange) : undefined));
  if (!range) return undefined;
  return { range, ...(typeof obj.placeholder === 'string' ? { placeholder: obj.placeholder } : {}) };
}

/** 收集 WorkspaceEdit（changes 与 documentChanges 两种形态）为 uri → TextEdit[]；跳过资源操作。 */
export function collectWorkspaceEdits(edit: unknown): { files: Array<{ uri: string; edits: LspTextEdit[] }>; skipped: number } {
  const map = new Map<string, LspTextEdit[]>();
  let skipped = 0;
  const push = (uri: string, edits: unknown) => {
    if (!Array.isArray(edits)) return;
    for (const raw of edits) {
      const item = raw as { range?: LspRange; newText?: string };
      const range = normalizeRange(item.range);
      if (!range || typeof item.newText !== 'string') {
        skipped++;
        continue;
      }
      const list = map.get(uri) ?? [];
      list.push({ range, newText: item.newText });
      map.set(uri, list);
    }
  };
  if (!edit || typeof edit !== 'object') return { files: [], skipped };
  const obj = edit as { changes?: Record<string, unknown>; documentChanges?: unknown[] };
  if (obj.changes && typeof obj.changes === 'object') {
    for (const [uri, edits] of Object.entries(obj.changes)) push(uri, edits);
  }
  if (Array.isArray(obj.documentChanges)) {
    for (const change of obj.documentChanges) {
      const item = change as { kind?: string; textDocument?: { uri?: string }; edits?: unknown };
      if (item.kind) {
        skipped++;
        continue;
      }
      if (item.textDocument?.uri) push(item.textDocument.uri, item.edits);
    }
  }
  return { files: [...map.entries()].map(([uri, edits]) => ({ uri, edits })), skipped };
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function offsetAt(text: string, starts: number[], pos: LspPos): number | undefined {
  const start = starts[pos.line];
  if (start === undefined) return undefined;
  const rawEnd = (starts[pos.line + 1] ?? text.length + 1) - 1;
  const lineEnd = rawEnd > start && text.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
  if (pos.character > lineEnd - start) return undefined;
  return start + pos.character;
}

/** 按 LSP 语义应用一组 TextEdit（倒序替换）；重叠/越界返回 error。 */
export function applyTextEdits(text: string, edits: LspTextEdit[]): { text?: string; error?: string } {
  const starts = lineStarts(text);
  const spans: Array<{ start: number; end: number; newText: string }> = [];
  for (const edit of edits) {
    const start = offsetAt(text, starts, edit.range.start);
    const end = offsetAt(text, starts, edit.range.end);
    if (start === undefined || end === undefined || start > end)
      return { error: `TextEdit 范围越界或非法: ${edit.range.start.line}:${edit.range.start.character}` };
    spans.push({ start, end, newText: edit.newText });
  }
  spans.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const span of spans) {
    if (span.end > lastStart) return { error: 'TextEdit 存在重叠区间，已中止' };
    out = out.slice(0, span.start) + span.newText + out.slice(span.end);
    lastStart = span.start;
  }
  return { text: out };
}

type RawCallItem = { name?: string; kind?: number; detail?: string; uri?: string; range?: LspRange; selectionRange?: LspRange };
type RawCall = { from?: RawCallItem; to?: RawCallItem; fromRanges?: LspRange[] };

export function callHierarchyRows(
  raw: unknown,
  direction: 'incoming' | 'outgoing',
  client: LspClient,
  root: string,
  allow?: (abs: string) => boolean,
): Array<{
  name: string;
  kind?: string;
  detail?: string;
  file: string;
  line: number;
  character: number;
  callSites: Array<{ line: number; character: number }>;
}> {
  if (!Array.isArray(raw)) return [];
  const rows: Array<{
    name: string;
    kind?: string;
    detail?: string;
    file: string;
    line: number;
    character: number;
    callSites: Array<{ line: number; character: number }>;
  }> = [];
  for (const entry of raw) {
    const call = entry as RawCall;
    const item = direction === 'incoming' ? call.from : call.to;
    if (!item?.uri) continue;
    const mapped = relativeInRoot(client, root, item.uri);
    if (!mapped || (allow && !allow(mapped.abs))) continue;
    const range = normalizeRange(item.selectionRange ?? item.range);
    const callSites = (call.fromRanges ?? [])
      .map((r) => normalizeRange(r))
      .filter((r): r is LspRange => !!r)
      .map((r) => ({ line: r.start.line + 1, character: r.start.character + 1 }));
    rows.push({
      name: String(item.name ?? ''),
      ...(kindName(item.kind) ? { kind: kindName(item.kind)! } : {}),
      ...(item.detail ? { detail: item.detail } : {}),
      file: mapped.rel,
      line: (range?.start.line ?? 0) + 1,
      character: (range?.start.character ?? 0) + 1,
      callSites,
    });
  }
  return rows;
}
