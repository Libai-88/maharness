/**
 * core/document/ooxml.ts —— docx/xlsx/pptx 共用的 OOXML + zip 原语。
 *
 * 只放"读包、解析 XML、取节点"这类不关心业务语义的动作：
 * 读取（formats.ts）与定点修改（patch.ts）都从这里取，避免两边各养一份。
 */
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

export const MAX_BYTES = 20 * 1024 * 1024;
const XML_LIMIT = 20 * 1024 * 1024;

export type XmlDoc = ReturnType<DOMParser['parseFromString']>;
export type XmlElement = ReturnType<XmlDoc['createElement']>;

export function elements(node: XmlDoc | XmlElement, local: string): XmlElement[] {
  return Array.from(node.getElementsByTagName('*')).filter((element) => element.localName === local);
}

export function xml(text: string): XmlDoc {
  if (text.length > XML_LIMIT || /<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('不支持包含实体声明或超限的 XML');
  return new DOMParser({
    onError: (level) => {
      if (level !== 'warning') throw new Error('文档 XML 损坏');
    },
  }).parseFromString(text, 'application/xml');
}

export function textOf(node: XmlElement, tag = 't') {
  return elements(node, tag)
    .map((element) => element.textContent ?? '')
    .join('');
}

export async function packageOf(bytes: Buffer): Promise<JSZip> {
  if (bytes.length > MAX_BYTES) throw new Error('文件超过 20 MB 上限');
  // Inspect central directory sizes before JSZip can decompress attacker-controlled entries.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error('Office ZIP 损坏或文件已加密');
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  let total = 0;
  if (count > 4096 || count === 0) throw new Error('Office 文件条目数超限');
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Office ZIP 目录损坏');
    const size = bytes.readUInt32LE(cursor + 24);
    total += size;
    if (size > XML_LIMIT || total > 100 * 1024 * 1024 || bytes.readUInt16LE(cursor + 8) & 1)
      throw new Error('Office 解压体积超限或条目加密');
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  if (Object.keys(zip.files).some((name) => /(^|\/)\.\.(\/|$)|^\//.test(name))) throw new Error('非法包成员路径');
  return zip;
}

export async function part(zip: JSZip, path: string) {
  const entry = zip.file(path);
  if (!entry) throw new Error(`缺少文档部件：${path}`);
  return xml(await entry.async('string'));
}

export function protectedPackage(zip: JSZip) {
  return Object.keys(zip.files).some((name) => /_xmlsignatures|vbaProject|encryption/i.test(name));
}

export async function loadBook(bytes: Buffer) {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  return book;
}

/** 首次定点修改前补一个 calcPr，让 Office 打开时按新值重算 */
export function appendCalcPr(doc: XmlDoc): XmlElement {
  const root = doc.documentElement;
  if (!root) throw new Error('工作簿结构损坏');
  const calc = doc.createElementNS(root.namespaceURI, 'calcPr');
  root.appendChild(calc);
  return calc;
}

export function paragraphs(doc: XmlDoc, format: string) {
  if (format === 'docx') return elements(doc, 'p');
  // Each ordinary text shape / table cell is an independently editable block.
  return elements(doc, 'txBody');
}
