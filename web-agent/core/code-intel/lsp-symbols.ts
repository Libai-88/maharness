/** LSP DocumentSymbol / SymbolInformation 解析与符号种类名称映射。 */
export interface LspSymbol {
  name: string;
  detail?: string;
  kind: string;
  kindNumber: number;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
  depth: number;
}

const SYMBOL_KINDS = [
  'unknown',
  'file',
  'module',
  'namespace',
  'package',
  'class',
  'method',
  'property',
  'field',
  'constructor',
  'enum',
  'interface',
  'function',
  'variable',
  'constant',
  'string',
  'number',
  'boolean',
  'array',
  'object',
  'key',
  'null',
  'enumMember',
  'struct',
  'event',
  'operator',
  'typeParameter',
] as const;

export function symbolKindName(kind: number): string {
  return SYMBOL_KINDS[Math.max(0, Math.min(SYMBOL_KINDS.length - 1, Number(kind) || 0))] ?? 'unknown';
}

type LspRange = { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
type RawSymbol = {
  name?: unknown;
  detail?: unknown;
  kind?: unknown;
  range?: LspRange;
  selectionRange?: LspRange;
  location?: { range?: LspRange };
  containerName?: unknown;
  children?: unknown[];
};

function rawDetail(item: RawSymbol): string | undefined {
  if (typeof item.detail === 'string') return item.detail;
  if (typeof item.containerName === 'string') return item.containerName;
  return undefined;
}

function rawRange(raw: RawSymbol): LspRange | undefined {
  return raw.selectionRange ?? raw.range ?? raw.location?.range;
}

function symbolFromRaw(raw: RawSymbol, depth: number): LspSymbol | null {
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!name) return null;
  const range = rawRange(raw);
  const kindNumber = Number(raw.kind) || 0;
  const detail = rawDetail(raw);
  const startLine = Number(range?.start?.line) || 0;
  const startChar = Number(range?.start?.character) || 0;
  return {
    name,
    ...(detail ? { detail } : {}),
    kind: symbolKindName(kindNumber),
    kindNumber,
    line: startLine,
    character: startChar,
    endLine: Number(range?.end?.line) || startLine,
    endCharacter: Number(range?.end?.character) || startChar,
    depth,
  };
}

function visitSymbol(raw: unknown, depth: number, out: LspSymbol[]): void {
  if (!raw || typeof raw !== 'object' || depth > 12) return;
  const item = raw as RawSymbol;
  const symbol = symbolFromRaw(item, depth);
  if (symbol) out.push(symbol);
  if (Array.isArray(item.children)) for (const child of item.children) visitSymbol(child, depth + 1, out);
}

export function parseDocumentSymbols(result: unknown): LspSymbol[] {
  if (!Array.isArray(result)) return [];
  const out: LspSymbol[] = [];
  for (const item of result) visitSymbol(item, 0, out);
  return out;
}
