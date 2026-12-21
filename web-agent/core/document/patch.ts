/**
 * core/document/patch.ts —— Office/CSV 的定点修改。
 *
 * 从 formats.ts 拆出来的理由：`patchContent` 曾是 127 行、复杂度 40 的单体，
 * 既过不了复杂度门禁，也没法单独测某条分支。这里按"校验 / csv / 单元格 / 段落"分段，
 * 每段都短到能一眼看完；读包与 XML 原语仍在 ooxml.ts。
 */
import { XMLSerializer } from '@xmldom/xmldom';
import type { Workbook } from 'exceljs';
import { csvRows, toCsv } from './csv';
import { readContent, versionOf } from './read';
import { appendCalcPr, elements, loadBook, packageOf, paragraphs, part, protectedPackage, type XmlDoc, type XmlElement } from './ooxml';
import { replaceWordText, wordBlocked, wordFields, wordProtection, wordText } from './word';

export interface Patch {
  blockId: string;
  expected: string;
  text: string;
}

/** 请求形状校验：版本一致、1–200 条、字段齐全、同一目标不重复 */
export function validatePatches(version: string, bytes: Buffer, patches: Patch[]): void {
  if (version !== versionOf(bytes)) throw new Error('FILE_VERSION_CONFLICT：文件版本已变化，请重新读取');
  if (
    !Array.isArray(patches) ||
    !patches.length ||
    patches.length > 200 ||
    patches.some((p) => !p || typeof p.blockId !== 'string' || typeof p.expected !== 'string' || typeof p.text !== 'string')
  )
    throw new Error('需要 1–200 个有效修改项');
  if (new Set(patches.map((p) => p.blockId)).size !== patches.length) throw new Error('同一目标只能修改一次');
}

function patchCsv(bytes: Buffer, patches: Patch[]): Buffer {
  const rows = csvRows(bytes.toString('utf8').replace(/^\ufeff/, ''));
  for (const patch of patches) {
    const match = /^row:(\d+):(\d+)$/.exec(patch.blockId);
    if (!match) throw new Error('CSV 定位格式为 row:行号:列号（从 1 开始）');
    const row = rows[Number(match[1]) - 1];
    const col = Number(match[2]) - 1;
    if (!row || row[col] !== patch.expected) throw new Error('目标原值不匹配');
    row[col] = patch.text;
  }
  return Buffer.from(toCsv(rows));
}

/** `A1` → [列号, 行号]，列号从 1 起 */
function cellAddress(value: string): [number, number] {
  const m = /^([A-Z]+)(\d+)$/.exec(value);
  if (!m) throw new Error('无效单元格地址');
  return [m[1].split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0), Number(m[2])];
}

/** 目标落在任一合并区域内时拒绝：ExcelJS 与 XML 两侧对合并单元格的写入语义不一致 */
function assertNotMerged(doc: XmlDoc, cellRef: string): void {
  const [col, row] = cellAddress(cellRef);
  const merged = elements(doc, 'mergeCell').some((node) => {
    const range = node.getAttribute('ref')?.split(':');
    if (!range?.[1]) return false;
    const [fromCol, fromRow] = cellAddress(range[0]);
    const [toCol, toRow] = cellAddress(range[1]);
    return col >= fromCol && col <= toCol && row >= fromRow && row <= toRow;
  });
  if (merged) throw new Error('合并单元格不支持定点修改');
}

/** 日期文本 → Excel 序列号；1904 基准与 1900 闰年 bug 都要照顾 */
function dateSerialOf(text: string, book: Workbook): number {
  const date = new Date(text);
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(text) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== text.slice(0, 10) ||
    date.getUTCFullYear() < (book.properties.date1904 ? 1904 : 1900)
  )
    throw new Error('日期新值必须是有效的 YYYY-MM-DD 或 UTC ISO 时间');
  const leapBug = date.getTime() < Date.UTC(1900, 2, 1) ? 1 : 0;
  return date.getTime() / 86_400_000 + 25569 - (book.properties.date1904 ? 1462 : leapBug);
}

/** 清空并重写单元格：日期/布尔优先，其次可解析为数字，否则内联字符串 */
function replaceCellValue(cell: XmlElement, text: string, previous: unknown, serial?: number): void {
  const doc = cell.ownerDocument;
  if (!doc) throw new Error('工作簿结构损坏');
  const ns = cell.namespaceURI;
  const value = () => doc.createElementNS(ns, 'v');
  while (cell.firstChild) cell.removeChild(cell.firstChild);
  if (serial !== undefined) {
    cell.removeAttribute('t');
    const node = value();
    node.textContent = String(serial);
    cell.appendChild(node);
    return;
  }
  if (typeof previous === 'boolean' && /^(true|false)$/i.test(text)) {
    cell.setAttribute('t', 'b');
    const node = value();
    node.textContent = text.toLowerCase() === 'true' ? '1' : '0';
    cell.appendChild(node);
    return;
  }
  if (typeof previous === 'number' && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    cell.removeAttribute('t');
    const node = value();
    node.textContent = text;
    cell.appendChild(node);
    return;
  }
  cell.setAttribute('t', 'inlineStr');
  const inline = doc.createElementNS(ns, 'is');
  const node = doc.createElementNS(ns, 't');
  node.setAttribute('xml:space', 'preserve');
  node.textContent = text;
  inline.appendChild(node);
  cell.appendChild(inline);
}

type Zip = Awaited<ReturnType<typeof packageOf>>;
type Getter = (name: string) => Promise<XmlDoc>;

/** sheetId → `xl/worksheets/sheetN.xml`：走 workbook.xml + 关系表，拒绝外部或异常目标 */
async function sheetPartOf(zip: Zip, sheetId: string): Promise<string> {
  const book = await part(zip, 'xl/workbook.xml');
  const sheet = elements(book, 'sheet').find((node) => node.getAttribute('sheetId') === sheetId);
  const rels = await part(zip, 'xl/_rels/workbook.xml.rels');
  const rel = elements(rels, 'Relationship').find((node) => node.getAttribute('Id') === sheet?.getAttribute('r:id'));
  const target = (rel?.getAttribute('Target') ?? '').replace(/^\/?xl\//, '');
  if (!/^worksheets\/sheet\d+\.xml$/.test(target)) throw new Error('不支持的工作表关系');
  return `xl/${target}`;
}

/** 单元格修补：定位工作表 → 合并检查 → 原值比对 → 写入 → 标记重算 */
async function patchSheetCell(zip: Zip, get: Getter, book: Workbook, patch: Patch): Promise<void> {
  const match = /^(\d+)!([A-Z]{1,3}[1-9]\d{0,6})$/.exec(patch.blockId);
  if (!match) throw new Error('无效单元格定位');
  const sheetId = match[1];
  const cellRef = match[2];
  const doc = await get(await sheetPartOf(zip, sheetId));
  const cell = elements(doc, 'c').find((node) => node.getAttribute('r') === cellRef);
  if (!cell || elements(cell, 'f').length) throw new Error('仅支持修改现有普通单元格');
  assertNotMerged(doc, cellRef);
  const original = book.getWorksheet(Number(sheetId))?.getCell(cellRef);
  if (!original || (typeof original.value === 'object' && original.value !== null && !(original.value instanceof Date)))
    throw new Error('富文本和链接单元格不支持定点修改，请创建结果表格');
  if (original.text !== patch.expected) throw new Error('目标原值不匹配，请重新读取');
  const serial = original.value instanceof Date ? dateSerialOf(patch.text, book) : undefined;
  replaceCellValue(cell, patch.text, original.value, serial);
  const workbook = await get('xl/workbook.xml');
  const calc = elements(workbook, 'calcPr')[0] ?? appendCalcPr(workbook);
  calc.setAttribute('fullCalcOnLoad', '1');
  calc.setAttribute('forceFullCalc', '1');
}

async function patchSlideBlock(get: Getter, patch: Patch): Promise<void> {
  const match = /^(ppt\/slides\/slide\d+\.xml)#(\d+)$/.exec(patch.blockId);
  if (!match) throw new Error('无效内容定位');
  const node = paragraphs(await get(match[1]), 'pptx')[Number(match[2])];
  if (!node) throw new Error('目标不存在');
  replaceText(node, patch.expected, patch.text);
}

export interface WordPatchResult {
  bytes?: Buffer;
  changes: { blockId: string; before: string; after: string }[];
  skipped: { blockId: string; reason: string }[];
}

function patchWordBlock(nodes: XmlElement[], fields: Set<XmlElement>, patch: Patch): string | undefined {
  const match = /^word\/document\.xml#(0|[1-9]\d*)$/.exec(patch.blockId);
  const node = match ? nodes[Number(match[1])] : undefined;
  if (!node) return 'Word 段落定位不存在，请重新读取';
  const blocked = wordBlocked(node, fields);
  if (blocked) return blocked;
  const current = wordText(node);
  if (current !== patch.expected) return '目标原文不匹配，请重新读取';
  if (current === patch.text) return '新旧原文相同';
  const { start, end, nextEnd } = edgesOf(current, patch.text);
  return replaceWordText(node, current, patch.text, start, end, patch.text.slice(start, nextEnd));
}

export async function patchWord(bytes: Buffer, version: string, patches: Patch[], atomic = false): Promise<WordPatchResult> {
  validatePatches(version, bytes, patches);
  const zip = await packageOf(bytes);
  if (protectedPackage(zip)) throw new Error('宏或数字签名文件禁止编辑');
  const protection = await wordProtection(zip);
  if (protection) throw new Error(protection);
  const name = 'word/document.xml';
  const doc = await part(zip, name);
  const nodes = paragraphs(doc, 'docx');
  const fields = wordFields(doc);
  const result: WordPatchResult = { changes: [], skipped: [] };
  for (const patch of patches) {
    const reason = patchWordBlock(nodes, fields, patch);
    if (reason && atomic) throw new Error(reason);
    if (reason) result.skipped.push({ blockId: patch.blockId, reason });
    else result.changes.push({ blockId: patch.blockId, before: patch.expected, after: patch.text });
  }
  if (!result.changes.length) return result;
  zip.file(name, new XMLSerializer().serializeToString(doc), { createFolders: false });
  result.bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await readContent(result.bytes, 'docx', { limit: 1 });
  return result;
}

export async function patchContent(bytes: Buffer, format: string, version: string, patches: Patch[]): Promise<Buffer> {
  if (format === 'docx') {
    const result = await patchWord(bytes, version, patches, true);
    if (!result.bytes) throw new Error('没有可应用的修改');
    return result.bytes;
  }
  validatePatches(version, bytes, patches);
  if (format === 'csv') return patchCsv(bytes, patches);
  if (format !== 'xlsx' && format !== 'pptx') throw new Error('此格式不支持定点修改');
  const zip = await packageOf(bytes);
  if (protectedPackage(zip)) throw new Error('宏或数字签名文件禁止编辑');
  const sheetBook = format === 'xlsx' ? await loadBook(bytes) : null;
  const changed = new Map<string, XmlDoc>();
  const get: Getter = async (name) => {
    const cached = changed.get(name);
    if (cached) return cached;
    const doc = await part(zip, name);
    changed.set(name, doc);
    return doc;
  };
  for (const patch of patches) {
    if (sheetBook) await patchSheetCell(zip, get, sheetBook, patch);
    else await patchSlideBlock(get, patch);
  }
  for (const [name, doc] of changed) zip.file(name, new XMLSerializer().serializeToString(doc), { createFolders: false });
  const result = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await readContent(result, format, { limit: 1 });
  return result;
}

/** 域、修订、内容控件、组合对象都无法只改文本就保持语义，一律拒绝 */
function assertPlainTarget(node: XmlElement): void {
  const tags = ['fldChar', 'fldSimple', 'instrText', 'ins', 'del', 'fld', 'br', 'tab', 'sdt', 'drawing', 'object'];
  if (tags.some((tag) => elements(node, tag).length)) throw new Error('目标含域、修订或复杂对象，无法安全修改');
  const ancestors = ['ins', 'del', 'sdt', 'grpSp'];
  for (let parent = node.parentNode; parent?.nodeType === 1; parent = parent.parentNode)
    if (ancestors.includes((parent as XmlElement).localName ?? '')) throw new Error('目标处于修订、内容控件或组合对象中');
}

/** 找出新旧文本的公共前缀/后缀，只把中间不同的一段写回，保留未变的 run */
function edgesOf(current: string, replacement: string) {
  let start = 0;
  while (start < current.length && start < replacement.length && current[start] === replacement[start]) start++;
  let end = current.length;
  let nextEnd = replacement.length;
  while (end > start && nextEnd > start && current[end - 1] === replacement[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  return { start, end, nextEnd };
}

/** 段落文本替换：只改文本节点，保留原 run 结构 */
function replaceText(node: XmlElement, expected: string, replacement: string): void {
  assertPlainTarget(node);
  const nodes = elements(node, 't');
  const sections = elements(node, 'p');
  const current = sections
    .map((p) =>
      elements(p, 't')
        .map((t) => t.textContent ?? '')
        .join(''),
    )
    .join('\n');
  if (current !== expected) throw new Error('目标原文不匹配，请重新读取');
  if (!nodes.length || sections.length !== 1) throw new Error('仅支持含普通单段文本的目标');
  const { start, end, nextEnd } = edgesOf(current, replacement);
  const insert = replacement.slice(start, nextEnd);
  let position = 0;
  let inserted = false;
  for (const text of nodes) {
    const value = text.textContent ?? '';
    const from = position;
    const to = position + value.length;
    position = to;
    if (to < start || from > end) continue;
    const prefix = value.slice(0, Math.max(0, start - from));
    const suffix = value.slice(Math.max(0, end - from));
    text.textContent = prefix + (inserted ? '' : insert) + suffix;
    text.setAttribute('xml:space', 'preserve');
    inserted = true;
  }
}
