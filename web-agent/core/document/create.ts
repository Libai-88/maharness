/**
 * core/document/create.ts —— 从 CreateSpec 生成 docx/xlsx/pptx/csv/md。
 *
 * 每种格式一个 builder，createContent 只做分发与生成后自检（生成物必须能被自己读回来）。
 */
import { MAX_BYTES } from './ooxml';
import { toCsv } from './csv';
import { readContent } from './read';

export interface CreateSpec {
  format: 'docx' | 'xlsx' | 'csv' | 'pptx' | 'md';
  title?: string;
  paragraphs?: { text: string; heading?: 1 | 2 | 3; bullet?: boolean }[];
  tables?: string[][][];
  sheets?: { name: string; rows: (string | number | boolean | null)[][] }[];
  slides?: { title: string; text?: string; rows?: string[][] }[];
  text?: string;
  blocks?: ({ text: string; heading?: 1 | 2 | 3; bullet?: boolean } | { rows: string[][] })[];
}

async function createDocx(spec: CreateSpec): Promise<Buffer> {
  const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun } = await import('docx');
  const headings = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };
  const table = (rows: string[][]) =>
    new Table({
      rows: rows.map(
        (row, index) =>
          new TableRow({
            tableHeader: index === 0,
            children: row.map((text) => new TableCell({ children: [new Paragraph(text)] })),
          }),
      ),
    });
  const content = (spec.blocks ?? spec.paragraphs ?? []).map((p) =>
    'rows' in p
      ? table(p.rows)
      : new Paragraph({
          children: [new TextRun(p.text)],
          heading: p.heading ? headings[p.heading] : undefined,
          bullet: p.bullet ? { level: 0 } : undefined,
        }),
  );
  const tables = (spec.tables ?? []).map(table);
  return Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [...(spec.title ? [new Paragraph({ text: spec.title, heading: HeadingLevel.TITLE })] : []), ...content, ...tables],
        },
      ],
    }),
  );
}

async function createXlsx(spec: CreateSpec): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  for (const sheet of spec.sheets ?? [{ name: 'Sheet1', rows: spec.tables?.[0] ?? [] }]) {
    const page = book.addWorksheet(sheet.name);
    page.addRows(sheet.rows);
    page.views = [{ state: 'frozen', ySplit: 1 }];
    page.getRow(1).font = { bold: true };
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function createPptx(spec: CreateSpec): Promise<Buffer> {
  const { default: PptxGenJS } = await import('pptxgenjs');
  const ppt = new PptxGenJS();
  ppt.layout = 'LAYOUT_WIDE';
  ppt.title = spec.title ?? '';
  ppt.subject = 'maharness';
  ppt.theme = { headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei' };
  for (const data of spec.slides ?? []) {
    const slide = ppt.addSlide();
    slide.addText(data.title, { x: 0.6, y: 0.4, w: 12, h: 0.8, fontSize: 28, bold: true, color: '222222' });
    if (data.text)
      slide.addText(data.text, {
        x: 0.6,
        y: 1.5,
        w: 12,
        h: data.rows ? 2.2 : 5.1,
        fontSize: 20,
        breakLine: false,
        fit: 'shrink',
        color: '333333',
      });
    if (data.rows)
      slide.addTable(
        data.rows.map((row) => row.map((text) => ({ text }))),
        { x: 0.6, y: data.text ? 3.9 : 1.5, w: 12, fontSize: 14, border: { color: 'DDDDDD', pt: 0.5 } },
      );
  }
  if (!spec.slides?.length) throw new Error('至少需要一张幻灯片');
  return (await ppt.write({ outputType: 'nodebuffer' })) as Buffer;
}

function createText(spec: CreateSpec): Buffer {
  if (spec.format === 'csv') return Buffer.from(toCsv(spec.sheets?.[0]?.rows ?? spec.tables?.[0] ?? []));
  return Buffer.from(spec.text ?? spec.paragraphs?.map((p) => p.text).join('\n\n') ?? '');
}

export async function createContent(spec: CreateSpec): Promise<Buffer> {
  let bytes: Buffer;
  if (spec.format === 'md' || spec.format === 'csv') bytes = createText(spec);
  else if (spec.format === 'docx') bytes = await createDocx(spec);
  else if (spec.format === 'xlsx') bytes = await createXlsx(spec);
  else if (spec.format === 'pptx') bytes = await createPptx(spec);
  else throw new Error('不支持的生成格式');
  if (bytes.length > MAX_BYTES) throw new Error('生成文件超过 20 MB');
  await readContent(bytes, spec.format, { limit: 1 });
  return bytes;
}
