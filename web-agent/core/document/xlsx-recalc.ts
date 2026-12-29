/**
 * core/document/xlsx-recalc.ts —— XLSX 公式重算（fast-formula-parser MIT 引擎 + OOXML 缓存值回写）。
 *
 *  - 只写引擎确实算出的缓存值；真实 Excel 错误码（#DIV/0! 等）写 t="e" 错误缓存，并支持 IFERROR 捕获；
 *  - 未实现函数/语法/外部引用/超大区间归入 unsupported，循环引用归入 circular，绝不把不支持静默当成 0；
 *  - 始终保留原 <f> 公式并设置 fullCalcOnLoad，由 Excel/WPS/LibreOffice 打开时可再全量重算。
 */
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { XMLSerializer } from '@xmldom/xmldom';
import { appendCalcPr, elements, loadBook, packageOf, part, protectedPackage, type XmlDoc, type XmlElement } from './ooxml';
import { readContent } from './read';

interface Position {
  row: number;
  col: number;
  sheet: string;
}
interface RangeRef {
  sheet?: string;
  from: { row: number; col: number };
  to: { row: number; col: number };
}
interface CellRef {
  sheet?: string;
  row: number;
  col: number;
}
interface FormulaErrorLike extends Error {
  error?: string;
  _error?: string;
  details?: unknown;
}
interface FormulaParserInstance {
  parse(formula: string, position: Position): unknown;
}
type FormulaParserCtor = new (opts: {
  onCell: (ref: CellRef) => unknown;
  onRange: (ref: RangeRef) => unknown[][];
}) => FormulaParserInstance;

const requireCjs = createRequire(import.meta.url);
const FormulaParserModule = requireCjs('fast-formula-parser') as FormulaParserCtor & {
  default?: FormulaParserCtor;
  FormulaError?: unknown;
};
const FormulaParser = FormulaParserModule.default ?? FormulaParserModule;
const FORMULA_ERROR_CTOR = (FormulaParserModule.FormulaError ?? null) as (new (...args: never[]) => FormulaErrorLike) | null;

const EXCEL_ERRORS = new Set(['#DIV/0!', '#N/A', '#VALUE!', '#REF!', '#NUM!', '#NULL!']);
const MAX_FORMULA_CELLS = 20_000;
const MAX_RANGE_AREA = 500_000;
const DETAIL_LIMIT = 200;

interface RawCell {
  formula?: string;
  literal?: unknown;
  ref: string;
}

type Outcome =
  | { kind: 'value'; value: unknown }
  | { kind: 'excel-error'; code: string; err: unknown }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'circular'; reason: string };

export interface XlsxRecalcReport {
  sheets: number;
  formulaCount: number;
  updated: number;
  errorCount: number;
  unsupportedCount: number;
  circularCount: number;
  errors: { cell: string; code: string }[];
  unsupported: { cell: string; reason: string }[];
  circular: string[];
  durationMs: number;
}

export interface XlsxRecalcResult {
  bytes: Uint8Array;
  report: XlsxRecalcReport;
}

class CellBlockSignal extends Error {
  constructor(
    readonly signalKind: 'unsupported' | 'circular',
    reason: string,
  ) {
    super(reason);
  }
}

function findSignal(value: unknown, depth = 0): CellBlockSignal | undefined {
  if (depth > 8 || !value || typeof value !== 'object') return undefined;
  if (value instanceof CellBlockSignal) return value;
  const record = value as { details?: unknown; cause?: unknown };
  return findSignal(record.details, depth + 1) ?? findSignal(record.cause, depth + 1);
}

function isFormulaError(value: unknown): value is FormulaErrorLike {
  if (FORMULA_ERROR_CTOR && value instanceof FORMULA_ERROR_CTOR) return true;
  return Boolean(value instanceof Error && typeof (value as FormulaErrorLike).error === 'string');
}

function colLetters(col: number): string {
  let s = '';
  for (let c = col; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
}

function refCol(ref: string): number {
  let col = 0;
  for (const ch of ref.replace(/[^A-Za-z]/g, '').toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
  return col;
}

function cellKey(sheet: string, ref: string): string {
  return `${sheet}!${ref}`;
}

function classifyFormulaError(value: FormulaErrorLike): Outcome {
  const code = String(value.error ?? value._error ?? '#VALUE!');
  if (EXCEL_ERRORS.has(code)) return { kind: 'excel-error', code, err: value };
  const inner =
    value.details && typeof value.details === 'object' ? String((value.details as Error).message || '') : String(value.details ?? '');
  const detail = [value.message, inner].filter((s) => s && !/^#ERROR!$/i.test(s)).join(' / ');
  const reason = code === '#NAME?' ? detail || '未知函数或名称（引擎不支持）' : detail || code;
  return { kind: 'unsupported', reason };
}

function classifyParsed(value: unknown): Outcome {
  const signal = findSignal(value);
  if (signal) return { kind: signal.signalKind, reason: signal.message };
  if (isFormulaError(value)) return classifyFormulaError(value);
  if (typeof value === 'number')
    return Number.isFinite(value) ? { kind: 'value', value } : { kind: 'unsupported', reason: '非有限数值结果' };
  if (typeof value === 'boolean' || typeof value === 'string') return { kind: 'value', value };
  return { kind: 'unsupported', reason: '公式返回了区域引用而非单一值' };
}

function excelSerialOf(date: Date, date1904: boolean): number {
  return date.getTime() / 86_400_000 + 25569 - (date1904 ? 1462 : date.getTime() < Date.UTC(1900, 2, 1) ? 1 : 0);
}

function literalOf(value: unknown, text: string, date1904: boolean): unknown {
  if (value instanceof Date) return excelSerialOf(value, date1904);
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  return text;
}

class WorkbookCalculator {
  private readonly grid: Map<string, Map<string, RawCell>> = new Map();
  private readonly sheetMaxRow = new Map<string, number>();
  private readonly outcomes = new Map<string, Outcome>();
  private readonly visiting = new Set<string>();
  private readonly parser: FormulaParserInstance;
  readonly order: string[] = [];
  private currentSheet = '';

  constructor(book: Awaited<ReturnType<typeof loadBook>>) {
    const date1904 = Boolean(book.properties.date1904);
    for (const ws of book.worksheets) {
      this.order.push(ws.name);
      const cells = new Map<string, RawCell>();
      let maxRow = 1;
      ws.eachRow({ includeEmpty: false }, (row) => {
        maxRow = Math.max(maxRow, row.number);
        row.eachCell({ includeEmpty: false }, (cell) => {
          const ref = cell.address.replace(/\$/g, '');
          const formula = cell.formula ? String(cell.formula).replace(/^=/, '') : undefined;
          cells.set(ref, { ref, ...(formula ? { formula } : { literal: literalOf(cell.value, cell.text, date1904) }) });
        });
      });
      this.grid.set(ws.name, cells);
      this.sheetMaxRow.set(ws.name, maxRow);
    }
    this.currentSheet = this.order[0] ?? 'Sheet1';
    this.parser = new FormulaParser({
      onCell: (ref) => this.resolveCell(ref.sheet || this.currentSheet, ref.row, ref.col),
      onRange: (range) => this.resolveRange(range),
    });
  }

  outcomesMap(): Map<string, Outcome> {
    return this.outcomes;
  }

  evaluateAll(): void {
    let seen = 0;
    for (const sheet of this.order) {
      for (const cell of this.grid.get(sheet)?.values() ?? []) {
        if (!cell.formula) continue;
        seen++;
        if (seen <= MAX_FORMULA_CELLS) this.cellOutcome(sheet, cell.ref);
        else this.outcomes.set(cellKey(sheet, cell.ref), { kind: 'unsupported', reason: '公式总数超过单次重算保护上限 20000' });
      }
    }
  }

  private cellOutcome(sheet: string, ref: string): Outcome {
    const key = cellKey(sheet, ref);
    const cached = this.outcomes.get(key);
    if (cached) return cached;
    const raw = this.grid.get(sheet)?.get(ref);
    if (!raw || !raw.formula) return { kind: 'value', value: raw?.literal };
    if (this.visiting.has(key)) return { kind: 'circular', reason: '检测到循环引用' };
    this.visiting.add(key);
    const previousSheet = this.currentSheet;
    this.currentSheet = sheet;
    try {
      const parsed = this.parser.parse(raw.formula, { sheet, row: Number(ref.match(/\d+/)?.[0] ?? 1), col: refCol(ref) });
      const outcome = classifyParsed(parsed);
      this.outcomes.set(key, outcome);
      return outcome;
    } catch (err) {
      const outcome = classifyParsed(err);
      this.outcomes.set(key, outcome);
      return outcome;
    } finally {
      this.currentSheet = previousSheet;
      this.visiting.delete(key);
    }
  }

  private resolveCell(sheet: string, row: number, col: number): unknown {
    const out = this.cellOutcome(sheet, `${colLetters(col)}${row}`);
    if (out.kind === 'value') return out.value;
    if (out.kind === 'excel-error') return out.err; // 返回 FormulaError 对象，IFERROR 与算术传播可正常工作
    throw new CellBlockSignal(out.kind, out.reason);
  }

  private resolveRange(range: RangeRef): unknown[][] {
    const sheet = range.sheet || this.currentSheet;
    const fromRow = range.from.row;
    const toRow = Math.min(range.to.row, range.to.row >= 1_000_000 ? (this.sheetMaxRow.get(sheet) ?? 1) : range.to.row);
    const area = Math.max(0, toRow - fromRow + 1) * Math.max(0, range.to.col - range.from.col + 1);
    if (area > MAX_RANGE_AREA) throw new CellBlockSignal('unsupported', `公式区间过大（${area} 单元格，超出重算保护上限）`);
    const rows: unknown[][] = [];
    for (let r = fromRow; r <= toRow; r++) {
      const line: unknown[] = [];
      for (let c = range.from.col; c <= range.to.col; c++) line.push(this.resolveCell(sheet, r, c));
      rows.push(line);
    }
    return rows;
  }
}

async function sheetPartMap(zip: Awaited<ReturnType<typeof packageOf>>): Promise<Map<string, string>> {
  const wb = await part(zip, 'xl/workbook.xml');
  const rels = await part(zip, 'xl/_rels/workbook.xml.rels');
  const map = new Map<string, string>();
  for (const node of elements(wb, 'sheet')) {
    const name = node.getAttribute('name') ?? '';
    const rid =
      node.getAttribute('r:id') ?? node.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? '';
    const rel = elements(rels, 'Relationship').find((r) => r.getAttribute('Id') === rid);
    const target = rel?.getAttribute('Target') ?? '';
    if (!name || !target || /^[a-z]+:/i.test(target) || rel?.getAttribute('TargetMode') === 'External') continue;
    map.set(name, target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('xl', target)));
  }
  return map;
}

function setCachedValue(doc: XmlDoc, node: XmlElement, type: 'n' | 'b' | 'str' | 'e', text: string): void {
  if (type === 'n') node.removeAttribute('t');
  else node.setAttribute('t', type);
  const oldV = Array.from(node.childNodes).find((child) => (child as XmlElement).localName === 'v') as XmlElement | undefined;
  const v = oldV ?? doc.createElementNS(node.namespaceURI, 'v');
  v.textContent = text;
  if (oldV) return;
  const f = Array.from(node.childNodes).find((child) => (child as XmlElement).localName === 'f');
  if (f?.nextSibling) node.insertBefore(v, f.nextSibling);
  else node.appendChild(v);
}

function outcomeFor(node: XmlElement, sheet: string, outcomes: Map<string, Outcome>): Outcome | undefined {
  if (!elements(node, 'f').length) return undefined;
  return outcomes.get(cellKey(sheet, node.getAttribute('r') ?? '')) ?? { kind: 'unsupported', reason: '未计算' };
}

function applyOutcome(doc: XmlDoc, node: XmlElement, label: string, out: Outcome, report: XlsxRecalcReport): void {
  report.formulaCount++;
  if (out.kind === 'value') {
    const kind = typeof out.value === 'boolean' ? 'b' : typeof out.value === 'number' ? 'n' : 'str';
    const text = typeof out.value === 'boolean' ? (out.value ? '1' : '0') : String(out.value ?? '');
    setCachedValue(doc, node, kind, text);
    report.updated++;
  } else if (out.kind === 'excel-error') {
    setCachedValue(doc, node, 'e', out.code);
    report.errorCount++;
    if (report.errors.length < DETAIL_LIMIT) report.errors.push({ cell: label, code: out.code });
  } else if (out.kind === 'circular') {
    report.circularCount++;
    if (report.circular.length < DETAIL_LIMIT) report.circular.push(label);
  } else {
    report.unsupportedCount++;
    if (report.unsupported.length < DETAIL_LIMIT) report.unsupported.push({ cell: label, reason: out.reason });
  }
}

export async function recalculateXlsx(bytes: Buffer): Promise<XlsxRecalcResult> {
  const started = Date.now();
  const zip = await packageOf(bytes);
  if (protectedPackage(zip)) throw new Error('宏或数字签名文件不支持公式重算');
  const partMap = await sheetPartMap(zip);
  if (!partMap.size) throw new Error('工作簿不包含可重算的工作表');
  const calc = new WorkbookCalculator(await loadBook(bytes));
  calc.evaluateAll();
  const outcomes = calc.outcomesMap();
  const report: XlsxRecalcReport = {
    sheets: calc.order.length,
    formulaCount: 0,
    updated: 0,
    errorCount: 0,
    unsupportedCount: 0,
    circularCount: 0,
    errors: [],
    unsupported: [],
    circular: [],
    durationMs: 0,
  };
  const serializer = new XMLSerializer();
  for (const [sheetName, partName] of partMap) {
    const doc = await part(zip, partName);
    for (const node of elements(doc, 'c')) {
      const out = outcomeFor(node, sheetName, outcomes);
      if (out) applyOutcome(doc, node, `${sheetName}!${node.getAttribute('r') ?? ''}`, out, report);
    }
    zip.file(partName, serializer.serializeToString(doc), { createFolders: false });
  }
  const wb = await part(zip, 'xl/workbook.xml');
  const calcPr = elements(wb, 'calcPr')[0] ?? appendCalcPr(wb);
  calcPr.setAttribute('fullCalcOnLoad', '1');
  calcPr.setAttribute('forceFullCalc', '1');
  zip.file('xl/workbook.xml', serializer.serializeToString(wb), { createFolders: false });
  const outBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await readContent(outBytes, 'xlsx', { limit: 5 });
  report.durationMs = Date.now() - started;
  return { bytes: new Uint8Array(outBytes), report };
}
