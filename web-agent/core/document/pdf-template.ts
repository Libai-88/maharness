/**
 * core/document/pdf-template.ts —— 基于 pdfme（MIT）的无头批量模板 PDF 生成（在 worker 中运行）。
 *
 *  - report：内置专业表格报告版式，传入 title/columns/rows 自动按页切分、每页重复表头；
 *  - pages：自定义 pdfme JSON 模板（仅放行 text/table/image 纯数据 schema），data 每条记录生成一页。
 * 中文字体：主线程传入本机 .ttf/.otf 字节做子集嵌入，写前用 fontkit 校验 CJK 字形覆盖，
 * 缺失字形直接明确报错，绝不静默输出豆腐块。
 */
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';

interface PdfMeSchema {
  name: string;
  type: string;
  position: { x: number; y: number };
  width: number;
  height: number;
  [key: string]: unknown;
}

interface PdfMeTemplate {
  basePdf: { width: number; height: number; padding: number[] } | string;
  schemas: PdfMeSchema[][];
}

type GenerateFn = (opts: {
  template: PdfMeTemplate;
  inputs: Record<string, unknown>[];
  plugins: Record<string, unknown>;
  options: Record<string, unknown>;
}) => Promise<Uint8Array>;

const requireCjs = createRequire(import.meta.url);
const generatorModule = requireCjs('@pdfme/generator') as { generate?: GenerateFn; default?: { generate: GenerateFn } };
const generatePdf = generatorModule.generate ?? generatorModule.default?.generate;
const schemasModule = requireCjs('@pdfme/schemas') as Record<string, unknown>;
const fontkitModule = requireCjs('fontkit') as {
  create: (bytes: Uint8Array) => { fonts?: unknown; hasGlyphForCodePoint?: (cp: number) => boolean };
};

const ALLOWED_TYPES = new Set(['text', 'table', 'image']);
const MAX_REPORT_ROWS = 5_000;
const MAX_PAGE_ITEMS = 1_000;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_CELL_CHARS = 500;
const FONT_NAME = 'cn';

export interface PdfTemplateRequest {
  mode?: 'report' | 'pages';
  title?: string;
  subtitle?: string;
  columns?: string[];
  rows?: (string | number | boolean)[][];
  pageRows?: number;
  colWidths?: number[];
  template?: Record<string, unknown>;
  data?: Record<string, unknown>[];
}

export interface PdfTemplateReport {
  mode: 'report' | 'pages';
  pages: number;
  inputCount: number;
  durationMs: number;
}

export interface PdfTemplateOutput {
  bytes: Uint8Array;
  report: PdfTemplateReport;
}

function num(value: unknown, fallback: number, min: number, max: number, label: string): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} 必须是 ${min}–${max} 之间的数字`);
  return n;
}

function normColWidths(raw: number[] | undefined, count: number): number[] {
  if (!raw?.length) return Array.from({ length: count }, () => Number((100 / count).toFixed(4)));
  if (raw.length !== count || raw.some((w) => !Number.isFinite(w) || w <= 0)) throw new Error('colWidths 必须与 columns 等长且为正数');
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((w) => Number(((w * 100) / sum).toFixed(4)));
}

function textSchema(name: string, y: number, height: number, fontSize: number): PdfMeSchema {
  return { name, type: 'text', position: { x: 16, y }, width: 178, height, fontSize, fontName: FONT_NAME, alignment: 'center' };
}

function buildTableSchema(positionY: number, height: number, columns: string[], colWidths?: number[]): PdfMeSchema {
  return {
    name: 'items',
    type: 'table',
    position: { x: 16, y: positionY },
    width: 178,
    height,
    fontName: FONT_NAME,
    fontSize: 10,
    head: columns,
    headWidthPercentages: normColWidths(colWidths, columns.length),
    columnStyles: {},
    headStyles: {},
    tableStyles: { borderWidth: 0.3, borderColor: '#888888' },
    bodyStyles: { rowHeight: 9 },
  };
}

function chunkReportInputs(
  rows: (string | number | boolean)[][],
  pageRows: number,
  title: string,
  subtitle: string,
): Record<string, unknown>[] {
  const inputs: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i += pageRows) {
    const slice = rows.slice(i, i + pageRows).map((r) => r.map((cell) => String(cell ?? '').slice(0, MAX_CELL_CHARS)));
    inputs.push({ title, subtitle, items: slice });
  }
  return inputs;
}

function assertReportTableInput(req: PdfTemplateRequest): { columns: string[]; rows: (string | number | boolean)[][] } {
  const columns = req.columns;
  const rows = req.rows;
  const badCol = !Array.isArray(columns) || columns.some((c) => typeof c !== 'string' || !c.trim() || c.length > 60);
  if (!Array.isArray(columns) || columns.length < 1 || columns.length > 8 || badCol) {
    throw new Error('columns 需要 1–8 个非空列名（每列不超过 60 字）');
  }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_REPORT_ROWS) {
    throw new Error(`rows 需要 1–${MAX_REPORT_ROWS} 行数据`);
  }
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length) throw new Error(`每行必须恰好包含 ${columns.length} 个单元格`);
  }
  return { columns, rows };
}

function buildReportPlan(req: PdfTemplateRequest): { template: PdfMeTemplate; inputs: Record<string, unknown>[]; inputCount: number } {
  const { columns, rows } = assertReportTableInput(req);
  const pageRows = Math.floor(num(req.pageRows, 18, 1, 40, 'pageRows'));
  const title = String(req.title ?? '数据报告').slice(0, 120);
  const subtitle = String(req.subtitle ?? '').slice(0, 200);
  const tableY = subtitle ? 34 : 28;
  const tableHeight = Math.min(297 - 16 - tableY, pageRows * 9 + 14);
  const schemas: PdfMeSchema[] = [textSchema('title', 16, 9, 18)];
  if (subtitle) schemas.push(textSchema('subtitle', 26, 6, 10));
  schemas.push(buildTableSchema(tableY, tableHeight, columns, req.colWidths));
  return {
    template: { basePdf: { width: 210, height: 297, padding: [16, 16, 16, 16] }, schemas: [schemas] },
    inputs: chunkReportInputs(rows, pageRows, title, subtitle),
    inputCount: rows.length,
  };
}

function normalizeBasePdf(raw: unknown): PdfMeTemplate['basePdf'] {
  if (typeof raw === 'string') {
    if (!raw || raw.length > 16_000_000 || !/^[A-Za-z0-9+/=\r\n]+$/.test(raw.slice(0, 4096))) {
      throw new Error('template.basePdf 字符串必须是合法的 PDF base64');
    }
    return raw.replace(/\s+/g, '');
  }
  const b = (raw ?? {}) as { width?: unknown; height?: unknown; padding?: unknown };
  const out = {
    width: num(b.width, 210, 30, 2000, 'basePdf.width'),
    height: num(b.height, 297, 30, 2000, 'basePdf.height'),
    padding: [0, 0, 0, 0],
  };
  if (b.padding !== undefined) {
    if (!Array.isArray(b.padding) || b.padding.length !== 4 || b.padding.some((n) => !Number.isFinite(Number(n)) || Number(n) < 0)) {
      throw new Error('basePdf.padding 必须是 4 个非负数字');
    }
    out.padding = b.padding.map(Number);
  }
  return out;
}

function styleRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function normalizeTableExtras(s: Record<string, unknown>, out: PdfMeSchema): void {
  if (!Array.isArray(s.head) || !s.head.length || s.head.length > 12)
    throw new Error(`表格字段 ${out.name} 的 head 需为 1–12 列的表头数组`);
  const head = s.head.map((h: unknown) => String(h).slice(0, 60));
  out.head = head;
  out.headWidthPercentages = normColWidths(
    Array.isArray(s.headWidthPercentages) ? s.headWidthPercentages.map(Number) : undefined,
    head.length,
  );
  out.columnStyles = styleRecord(s.columnStyles);
  out.headStyles = styleRecord(s.headStyles);
  out.bodyStyles = styleRecord(s.bodyStyles);
  const tableStyles = styleRecord(s.tableStyles);
  out.tableStyles = Object.keys(tableStyles).length ? tableStyles : { borderWidth: 0.3, borderColor: '#888888' };
}

function normalizeSchema(item: unknown): PdfMeSchema {
  const s = styleRecord(item);
  const name = typeof s.name === 'string' ? s.name : '';
  const stype = typeof s.type === 'string' ? s.type : '';
  if (!/^[A-Za-z][\w-]{0,80}$/.test(name)) throw new Error(`模板字段 name 不合法：${name || String(s.name)}`);
  if (!ALLOWED_TYPES.has(stype)) throw new Error(`模板字段 ${name} 的 type 仅支持 text/table/image（不支持 ${stype}）`);
  const pos = styleRecord(s.position);
  const out: PdfMeSchema = {
    name,
    type: stype,
    position: { x: num(pos.x, NaN, 0, 5000, `${name}.position.x`), y: num(pos.y, NaN, 0, 5000, `${name}.position.y`) },
    width: num(s.width, NaN, 1, 5000, `${name}.width`),
    height: num(s.height, NaN, 1, 5000, `${name}.height`),
    fontName: FONT_NAME,
  };
  if (s.fontSize !== undefined) out.fontSize = num(s.fontSize, 10, 4, 120, `${name}.fontSize`);
  if (typeof s.alignment === 'string' && ['left', 'center', 'right', 'justify'].includes(s.alignment)) out.alignment = s.alignment;
  if (stype === 'table') normalizeTableExtras(s, out);
  return out;
}

function normalizePageInputs(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_PAGE_ITEMS) {
    throw new Error(`pages 模式的 data 需要 1–${MAX_PAGE_ITEMS} 条记录`);
  }
  if (JSON.stringify(raw).length > 12_000_000) throw new Error('data 数据量过大（JSON 超过 12 MB），请分批生成');
  return raw.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`data 第 ${idx + 1} 条必须是键值对象`);
    return entry as Record<string, unknown>;
  });
}

function normalizeCustomPlan(req: PdfTemplateRequest): { template: PdfMeTemplate; inputs: Record<string, unknown>[]; inputCount: number } {
  const rawTpl = (req.template ?? {}) as { basePdf?: unknown; schemas?: unknown };
  if (!rawTpl || !Array.isArray(rawTpl.schemas) || !rawTpl.schemas.length) throw new Error('pages 模式需要提供含 schemas 的 template');
  const first = rawTpl.schemas[0];
  const groups: unknown[][] = Array.isArray(first) ? (rawTpl.schemas as unknown[][]) : [rawTpl.schemas as unknown[]];
  if (groups.length > 50) throw new Error('模板单套页数上限为 50');
  const schemas = groups.map((group) => {
    if (!Array.isArray(group) || !group.length || group.length > 100) throw new Error('模板每组 schema 需包含 1–100 个字段');
    return group.map(normalizeSchema);
  });
  const inputs = normalizePageInputs(req.data);
  return { template: { basePdf: normalizeBasePdf(rawTpl.basePdf), schemas }, inputs, inputCount: inputs.length };
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out);
}

function findMissingCjk(strings: string[], hasGlyph: (cp: number) => boolean): string[] {
  const missing: string[] = [];
  const seen = new Set<number>();
  for (const text of strings) {
    for (const ch of text) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp < 0x2e80 || cp > 0x9fff || seen.has(cp)) continue;
      seen.add(cp);
      if (!hasGlyph(cp)) missing.push(ch);
      if (missing.length >= 8) return missing;
    }
  }
  return missing;
}

function assertFontCoversText(fontData: Uint8Array, inputs: Record<string, unknown>[]): void {
  const font = fontkitModule.create(fontData);
  if (font.fonts && Array.isArray(font.fonts)) throw new Error('不支持 .ttc 字体集合，请指定 .ttf 或 .otf 单字体文件');
  if (typeof font.hasGlyphForCodePoint !== 'function') return;
  const strings: string[] = [];
  collectStrings(inputs, strings);
  const missing = findMissingCjk(strings, font.hasGlyphForCodePoint.bind(font));
  if (missing.length)
    throw new Error(`所选字体缺少以下中文字形：${missing.join('、')}；请指定支持中文的 fontPath（.ttf/.otf），拒绝输出缺字豆腐块`);
}

export async function renderPdfTemplate(req: PdfTemplateRequest, fontData: Uint8Array): Promise<PdfTemplateOutput> {
  const started = Date.now();
  if (!fontData || fontData.byteLength < 1024) throw new Error('未提供有效的字体文件内容');
  if (!generatePdf) throw new Error('未能加载 pdfme 生成器');
  const mode = req.mode ?? (req.columns || req.rows ? 'report' : 'pages');
  const plan = mode === 'report' ? buildReportPlan(req) : normalizeCustomPlan(req);
  assertFontCoversText(fontData, plan.inputs);
  const pdf = await generatePdf({
    template: plan.template,
    inputs: plan.inputs,
    plugins: { text: schemasModule.text, table: schemasModule.table, image: schemasModule.image },
    options: { font: { [FONT_NAME]: { data: new Uint8Array(fontData), fallback: true, subset: true } }, timeout: 60 },
  });
  if (!pdf || pdf.byteLength < 100) throw new Error('pdfme 未能生成有效 PDF');
  if (pdf.byteLength > MAX_PDF_BYTES) throw new Error('生成的 PDF 超过 20 MB 上限，请减少数据量或分页批次');
  const doc = await PDFDocument.load(pdf);
  return { bytes: pdf, report: { mode, pages: doc.getPageCount(), inputCount: plan.inputCount, durationMs: Date.now() - started } };
}
