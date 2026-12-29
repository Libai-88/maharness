/**
 * core/document/read.ts —— 文档读取：把任意支持格式解成统一的 DocumentBlock 列表。
 *
 * 每种格式一个 reader，readContent 只做"分发 + 窗口化"；
 * 这样新增格式只加一个 reader，不会再把单个函数推到几百行。
 */
import { createHash } from 'node:crypto';
import type { DocumentBlock, DocumentContent } from '../../kernel/core-sdk/content';
import type { BlockExtrasFields, DocumentComment } from './document-types';
import { csvRows } from './csv';
import { MAX_BYTES, elements, loadBook, packageOf, paragraphs, part, protectedPackage, textOf } from './ooxml';
import { extractDocxExtras, headingLevelOf, slideNotes } from './office-extras';
import { wordBlocked, wordFields, wordProtection, wordTableRows, wordText } from './word';

export const versionOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** 文档块的统一形状：读取侧用它描述"哪一段"，修改侧按 id 定位 */
export function block(
  id: string,
  type: DocumentBlock['type'],
  text: string,
  version: string,
  extra: Partial<DocumentBlock['anchor']> = {},
): RichBlock {
  return { id, type, text, anchor: { version, blockId: id, ...extra } };
}

export type RichBlock = DocumentBlock & BlockExtrasFields;
export type RichDocumentContent = Omit<DocumentContent, 'blocks'> & { blocks: RichBlock[]; annotations?: DocumentComment[] };
type Blocks = { blocks: RichBlock[]; warnings: string[]; editable: boolean; extras?: DocumentComment[] };

function docxBlockType(node: ReturnType<typeof paragraphs>[number]): DocumentBlock['type'] {
  if (headingLevelOf(node) || elements(node, 'pStyle').some((p) => /heading|标题/i.test(p.getAttribute('w:val') ?? ''))) return 'heading';
  return elements(node, 'numPr').length ? 'listItem' : 'paragraph';
}

async function readDocx(zip: Awaited<ReturnType<typeof packageOf>>, bytes: Buffer, version: string): Promise<Blocks> {
  const doc = await part(zip, 'word/document.xml');
  const { default: mammoth } = await import('mammoth');
  const semantic = await mammoth.extractRawText({ buffer: bytes });
  const blocks: RichBlock[] = [];
  const warnings = semantic.messages.map((message) => message.message).slice(0, 5);
  const fields = wordFields(doc);
  const protection = await wordProtection(zip);
  const restriction = protectedPackage(zip) ? '宏或数字签名文件禁止编辑' : protection;
  if (protection) warnings.push(protection);
  const nodes = paragraphs(doc, 'docx');
  nodes.forEach((node, index) => {
    const id = `word/document.xml#${index}`;
    const level = headingLevelOf(node);
    const value = block(id, docxBlockType(node), wordText(node), version);
    value.editBlockReason = restriction ?? wordBlocked(node, fields) ?? (value.text ? undefined : '目标没有可用的普通文本片段');
    if (level) value.headingLevel = level;
    blocks.push(value);
  });
  elements(doc, 'tbl').forEach((node, index) => {
    const value = block(`table:${index}`, 'table', '', version);
    value.rows = wordTableRows(node);
    value.editBlockReason = '请定位到表格单元格内的具体段落';
    blocks.push(value);
  });
  const extras = await extractDocxExtras(zip, doc, nodes, warnings);
  for (const value of blocks) {
    if (extras.links.get(value.id)) value.links = extras.links.get(value.id);
    if (extras.notes.get(value.id)) value.notes = extras.notes.get(value.id);
    if (extras.comments.get(value.id)) value.comments = extras.comments.get(value.id);
  }
  if (extras.trackedChanges > 0) warnings.push(`文档含 ${extras.trackedChanges} 处未接受的修订标记，正文为可见文本口径`);
  warnings.push('内容预览，不代表原始分页或完整版式');
  return { blocks, warnings, editable: blocks.some((value) => !value.editBlockReason), extras: extras.orphanComments };
}

async function readXlsx(bytes: Buffer, version: string): Promise<Blocks> {
  const book = await loadBook(bytes);
  const blocks: RichBlock[] = [];
  let cells = 0;
  for (const sheet of book.worksheets) {
    sheet.eachRow((row) => {
      row.eachCell((cell) => {
        if (++cells > 100_000) throw new Error('工作簿非空单元格超过 100000 个');
        const value = block(`${sheet.id}!${cell.address}`, 'cell', cell.text, version, {
          sheet: sheet.name,
          cell: cell.address,
        });
        if (cell.formula) {
          value.formula = cell.formula;
          value.text = cell.result === undefined ? '' : String(cell.result);
        }
        blocks.push(value);
      });
    });
  }
  return { blocks, warnings: ['内容预览；公式显示缓存值，修改后需由 Office 重算'], editable: true };
}

type Zip = Awaited<ReturnType<typeof packageOf>>;

/** 一张幻灯片 → 段落块、表格块、图片块（按此顺序） */
async function readSlide(zip: Zip, name: string, index: number, version: string): Promise<DocumentBlock[]> {
  const slide = index + 1;
  const doc = await part(zip, name);
  const blocks: RichBlock[] = [];
  paragraphs(doc, 'pptx').forEach((node, at) => {
    const text = elements(node, 'p')
      .map((p) => textOf(p))
      .join('\n');
    blocks.push(block(`${name}#${at}`, 'paragraph', text, version, { slide }));
  });
  elements(doc, 'tbl').forEach((node, at) => {
    const table = block(`${name}:table:${at}`, 'table', '', version, { slide });
    table.rows = elements(node, 'tr').map((row) =>
      elements(row, 'tc').map((cell) =>
        elements(cell, 'p')
          .map((p) => textOf(p))
          .join('\n'),
      ),
    );
    blocks.push(table);
  });
  const relPath = `${name.replace('slides/', 'slides/_rels/')}.rels`;
  const relationships = zip.file(relPath) ? await part(zip, relPath) : null;
  if (relationships)
    for (const image of elements(doc, 'blip')) {
      const relationship = elements(relationships, 'Relationship').find((r) => r.getAttribute('Id') === image.getAttribute('r:embed'));
      const target = relationship?.getAttribute('Target') ?? '';
      const inline = relationship && relationship.getAttribute('TargetMode') !== 'External';
      if (!inline || !/^\.\.\/media\/[\w.-]+\.(png|jpe?g)$/i.test(target)) continue;
      const data = await zip.file(`ppt/${target.slice(3)}`)?.async('nodebuffer');
      if (!data || data.length > 1024 * 1024) continue;
      const item = block(`${name}:image:${blocks.length}`, 'image', '幻灯片图片', version, { slide });
      item.image = `data:image/${/\.png$/i.test(target) ? 'png' : 'jpeg'};base64,${data.toString('base64')}`;
      blocks.push(item);
    }
  const notes = await slideNotes(zip, relationships);
  if (notes) {
    const noteBlock = block(`${name}:speaker-notes`, 'paragraph', notes, version, { slide });
    noteBlock.speakerNotes = true;
    noteBlock.editBlockReason = '演讲者备注为只读内容';
    blocks.push(noteBlock);
  }
  return blocks;
}

async function readPptx(zip: Zip, version: string): Promise<Blocks> {
  const presentation = await part(zip, 'ppt/presentation.xml');
  const rels = await part(zip, 'ppt/_rels/presentation.xml.rels');
  const names = elements(presentation, 'sldId').map((node) => {
    const rel = elements(rels, 'Relationship').find((r) => r.getAttribute('Id') === node.getAttribute('r:id'));
    const target = rel?.getAttribute('Target') ?? '';
    if (!/^slides\/slide\d+\.xml$/.test(target)) throw new Error('不支持的幻灯片关系');
    return `ppt/${target}`;
  });
  const blocks: RichBlock[] = [];
  for (const [index, name] of names.entries()) blocks.push(...(await readSlide(zip, name, index, version)));
  return { blocks, warnings: ['内容预览，不代表原始版式；组合对象不支持定点修改'], editable: true };
}

async function readPdf(bytes: Buffer, version: string, pages?: number[]): Promise<Blocks> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: bytes });
  const blocks: RichBlock[] = [];
  const warnings: string[] = [];
  try {
    const text = await parser.getText(pages?.length ? { partial: pages } : {});
    for (const page of text.pages) blocks.push(block(`page:${page.num}`, 'page', page.text, version, { page: page.num }));
    try {
      const tables = await parser.getTable(pages?.length ? { partial: pages } : {});
      let index = 0;
      for (const page of tables.pages)
        for (const rows of page.tables) {
          if (index >= 20) break;
          const value = block(`page:${page.num}:table:${index++}`, 'table', '', version, { page: page.num });
          value.rows = rows.slice(0, 200).map((row) => row.slice(0, 50));
          blocks.push(value);
        }
    } catch {
      warnings.push('本次未能检测 PDF 表格；可依据原页检查');
    }
  } finally {
    await parser.destroy();
  }
  warnings.push('扫描件可使用 ocr_pdf 内置中文识别（首次需在设置页安装模型，或配置外部 OCR）；PDF 合并/重排/旋转/页码可用 edit_pdf_pages');
  return { blocks, warnings, editable: false };
}

/** 按格式解出全部块，并把"能否定点修改"的判定收在这里 */
async function blocksOf(bytes: Buffer, format: string, version: string, pages?: number[]): Promise<Blocks> {
  if (['docx', 'xlsx', 'pptx'].includes(format)) {
    const zip = await packageOf(bytes);
    if (protectedPackage(zip)) {
      const inner = format === 'docx' ? await readDocx(zip, bytes, version) : await readPptx(zip, version);
      return { ...inner, editable: false, warnings: ['包含宏或数字签名，禁止编辑', ...inner.warnings] };
    }
    if (format === 'docx') return readDocx(zip, bytes, version);
    return format === 'xlsx' ? readXlsx(bytes, version) : readPptx(zip, version);
  }
  if (format === 'pdf') return readPdf(bytes, version, pages);
  if (format === 'csv') {
    const blocks = csvRows(bytes.toString('utf8').replace(/^\ufeff/, '')).map((row, index) => {
      const value = block(`row:${index + 1}`, 'table', row.join(', '), version);
      value.rows = [row];
      return value;
    });
    return { blocks, warnings: [], editable: true };
  }
  if (['md', 'txt', 'json', 'bib'].includes(format))
    return { blocks: [block('text', 'paragraph', bytes.toString('utf8'), version)], warnings: [], editable: false };
  throw new Error('不支持此格式，请使用 PDF、DOCX、XLSX、CSV、PPTX、Markdown 或文本');
}

/** 单块截断：正文 4 万字、表格 200×50、单元格 2000 字，逐级让出剩余预算 */
function clip(value: DocumentBlock, used: number): { value: DocumentBlock; used: number; truncated: boolean } {
  const text = value.text.slice(0, 40_000 - used);
  let chars = used + text.length;
  let truncated = text.length < value.text.length;
  const rows: string[][] = [];
  if (value.rows)
    for (const row of value.rows.slice(0, 200)) {
      if (chars >= 40_000) {
        truncated = true;
        break;
      }
      const cells: string[] = [];
      for (const cell of row.slice(0, 50)) {
        const bounded = cell.slice(0, Math.min(2000, 40_000 - chars));
        chars += bounded.length;
        cells.push(bounded);
        truncated ||= bounded.length < cell.length;
        if (chars >= 40_000) break;
      }
      truncated ||= cells.length < row.length;
      rows.push(cells);
    }
  truncated ||= Boolean(value.rows && rows.length < value.rows.length);
  return { value: { ...value, text, ...(value.rows ? { rows } : {}) }, used: chars, truncated };
}

export async function readContent(
  bytes: Buffer,
  format: string,
  options: { offset?: number; limit?: number; pages?: number[]; blockId?: string } = {},
): Promise<RichDocumentContent> {
  if (bytes.length > MAX_BYTES) throw new Error('文件超过 20 MB 上限');
  const version = versionOf(bytes);
  const { blocks, warnings, editable, extras } = await blocksOf(bytes, format, version, options.pages);
  const targetOffset = options.blockId ? blocks.findIndex((item) => item.id === options.blockId) : -1;
  if (options.blockId && targetOffset < 0) throw new Error('来源定位不存在，请重新读取');
  const offset = targetOffset >= 0 ? targetOffset : Math.max(0, Math.floor(options.offset ?? 0));
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 60)));
  let used = 0;
  const selected: RichBlock[] = [];
  for (const value of blocks.slice(offset, offset + limit)) {
    if (used >= 40_000) break;
    const clipped = clip(value, used);
    used = clipped.used;
    if (clipped.truncated) warnings.push(`内容块 ${value.id} 超过预览上限，已截断；定点修改前须缩小目标`);
    selected.push(clipped.value);
  }
  const next = offset + selected.length;
  const result: RichDocumentContent = {
    format,
    version,
    blocks: selected,
    total: blocks.length,
    nextOffset: next < blocks.length ? next : undefined,
    warnings,
    editable,
    ...(extras?.length ? { annotations: extras } : {}),
  };
  return result;
}
