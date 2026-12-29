/**
 * core/document/validate-office.ts —— 在隔离 worker 中执行的 OOXML 深度结构体检。
 *
 * 校验真实 ZIP 中央目录与部件可解析性（而非只看 PK 魔数）、标题跳级、占位符残留、
 * 必需章节缺失、未处理批注/修订、表格列网格一致性、XLSX 公式错误缓存与空工作表。
 */
import type { Worksheet } from 'exceljs';
import { elements, loadBook, packageOf, part, type XmlDoc } from './ooxml';
import { extractDocxExtras, headingLevelOf } from './office-extras';
import { wordText } from './word';
import { sectionsStructureChecks, type DeepValidateOptions, type TextSection, type ValidationIssue } from './validate-rules';

type Report = { issues: ValidationIssue[]; warnings: ValidationIssue[] };

function corrupt(format: string): Report {
  return {
    issues: [{ code: `${format.toUpperCase()}_CORRUPT`, message: 'Office 包损坏、已加密或不是合法的 OOXML 文件' }],
    warnings: [],
  };
}

function docxHeadings(sections: TextSection[], levels: (number | undefined)[]): TextSection[] {
  return sections.map((section, index) => ({ ...section, level: levels[index] })).filter((section) => section.level !== undefined);
}

function tableGridWarnings(doc: XmlDoc): ValidationIssue[] {
  const warnings: ValidationIssue[] = [];
  const tables = elements(doc, 'tbl').slice(0, 50);
  tables.forEach((table, index) => {
    if (warnings.length >= 5) return;
    const widths = elements(table, 'tr')
      .slice(0, 200)
      .map((row) =>
        elements(row, 'tc').reduce((sum, cell) => {
          const span = elements(cell, 'gridSpan')[0]?.getAttribute('w:val');
          return sum + Math.max(1, Number(span) || 1);
        }, 0),
      )
      .filter((width) => width > 0);
    if (widths.length > 1 && widths.some((width) => width !== widths[0])) {
      warnings.push({
        code: 'TABLE_COLUMN_INCONSISTENT',
        message: `第 ${index + 1} 个表格各行列网格数不一致（${[...new Set(widths)].join(' / ')}）`,
      });
    }
  });
  return warnings;
}

async function validateDocx(bytes: Buffer, options: DeepValidateOptions): Promise<Report> {
  const zip = await packageOf(bytes).catch(() => null);
  if (!zip) return corrupt('docx');
  if (!zip.file('word/document.xml'))
    return { issues: [{ code: 'MISSING_PART', message: 'DOCX 缺少 word/document.xml 主文档部件' }], warnings: [] };
  try {
    const doc = await part(zip, 'word/document.xml');
    const nodes = elements(doc, 'p');
    const levels = nodes.map((node) => headingLevelOf(node));
    const sections: TextSection[] = nodes.map((node, index) => ({
      id: `word/document.xml#${index}`,
      text: wordText(node),
      ...(levels[index] !== undefined ? { level: levels[index] } : {}),
    }));
    const structural = sectionsStructureChecks(sections, docxHeadings(sections, levels), options, true);
    const extras = await extractDocxExtras(zip, doc, nodes, []).catch(() => null);
    const warnings = [...structural.warnings, ...tableGridWarnings(doc)];
    const commentCount = extras
      ? [...extras.comments.values()].reduce((sum, list) => sum + list.length, 0) + extras.orphanComments.length
      : 0;
    if (commentCount > 0) warnings.push({ code: 'UNRESOLVED_COMMENTS', message: `文档仍有 ${commentCount} 条批注未处理或删除` });
    if (extras && extras.trackedChanges > 0)
      warnings.push({ code: 'TRACKED_REVISIONS_LEFT', message: `文档仍有 ${extras.trackedChanges} 处插入/删除修订标记未接受` });
    return { issues: structural.issues, warnings };
  } catch {
    return { issues: [{ code: 'DOCX_XML_CORRUPT', message: 'word/document.xml 解析失败，文档主体 XML 损坏' }], warnings: [] };
  }
}

function cellHasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'object') return true;
  return String(value).trim().length > 0;
}

function formulaErrorOf(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const rec = value as { error?: unknown; result?: unknown; formula?: unknown };
  if (typeof rec.error === 'string' && rec.error.startsWith('#')) return rec.error;
  if ('formula' in rec && typeof rec.result === 'string' && rec.result.startsWith('#')) return rec.result;
  return '';
}

function inspectWorksheet(sheet: Worksheet, warnings: ValidationIssue[]): number {
  let nonEmpty = 0;
  let formulaErrors = 0;
  sheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell((cell) => {
      if (cellHasValue(cell.value)) nonEmpty++;
      const errorValue = formulaErrorOf(cell.value);
      if (errorValue && formulaErrors < 10) {
        formulaErrors++;
        warnings.push({
          code: 'FORMULA_ERROR_CACHE',
          message: `${sheet.name}!${cell.address} 公式缓存结果为错误值 ${errorValue}`,
          blockId: `${sheet.id}!${cell.address}`,
        });
      }
    });
  });
  return nonEmpty;
}

async function validateXlsx(bytes: Buffer): Promise<Report> {
  const zip = await packageOf(bytes).catch(() => null);
  if (!zip) return corrupt('xlsx');
  const book = await loadBook(bytes).catch(() => null);
  if (!book) return { issues: [{ code: 'XLSX_READ_FAILED', message: 'XLSX 工作簿读取失败（部件或样式表损坏）' }], warnings: [] };
  const warnings: ValidationIssue[] = [];
  for (const sheet of book.worksheets.slice(0, 50)) {
    const sheetWarnings: ValidationIssue[] = [];
    const nonEmpty = inspectWorksheet(sheet, sheetWarnings);
    if (nonEmpty === 0) warnings.push({ code: 'EMPTY_SHEET', message: `工作表“${sheet.name}”为空` });
    warnings.push(...sheetWarnings.slice(0, 10));
  }
  return { issues: [], warnings };
}

export async function validateOffice(bytes: Buffer, format: string, options: DeepValidateOptions = {}): Promise<Report> {
  if (format === 'docx') return validateDocx(bytes, options);
  if (format === 'xlsx') return validateXlsx(bytes);
  return { issues: [], warnings: [] };
}
