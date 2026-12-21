import type JSZip from 'jszip';
import { elements, part, type XmlDoc, type XmlElement } from './ooxml';

const isWord = (node: XmlElement, tag?: string) =>
  (node.namespaceURI === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' ||
    node.namespaceURI === 'http://purl.oclc.org/ooxml/wordprocessingml/main') &&
  (!tag || node.localName === tag);

const children = (node: XmlElement) => Array.from(node.childNodes).filter((child): child is XmlElement => child.nodeType === 1);

export function wordText(node: XmlElement): string {
  return children(node)
    .map((child) => {
      if (isWord(child, 'p') || isWord(child, 'del') || isWord(child, 'moveFrom') || isWord(child, 'pPr') || isWord(child, 'rPr'))
        return '';
      if (isWord(child, 't')) return child.textContent ?? '';
      if (isWord(child, 'tab') || isWord(child, 'ptab')) return '\t';
      if (isWord(child, 'br') || isWord(child, 'cr')) return '\n';
      return wordText(child);
    })
    .join('');
}

export function wordTableRows(table: XmlElement): string[][] {
  return children(table)
    .filter((node) => isWord(node, 'tr'))
    .map((row) =>
      children(row)
        .filter((node) => isWord(node, 'tc'))
        .map((cell) =>
          children(cell)
            .filter((node) => isWord(node, 'p'))
            .map(wordText)
            .join('\n'),
        ),
    );
}

export function wordFields(doc: XmlDoc): Set<XmlElement> {
  const active = new Set<XmlElement>();
  let depth = 0;
  for (const node of Array.from(doc.getElementsByTagName('*'))) {
    if (!isWord(node)) continue;
    if (node.localName === 'p' && depth > 0) active.add(node);
    if (node.localName !== 'fldChar') continue;
    // Nested text boxes are a separate story and cannot close a body field.
    let parent = node.parentNode;
    while (parent?.nodeType === 1 && !isWord(parent as XmlElement, 'txbxContent')) parent = parent.parentNode;
    if (parent?.nodeType === 1) continue;
    const type = node.getAttributeNS(node.namespaceURI, 'fldCharType');
    if (type === 'begin') depth++;
    if (type === 'end' && depth > 0) depth--;
  }
  return active;
}

export function wordBlocked(paragraph: XmlElement, activeFields: Set<XmlElement>): string | undefined {
  if (!isWord(paragraph, 'p')) return '不是 Word 正文段落';
  if (activeFields.has(paragraph)) return '目标处于跨段域中';
  for (let parent = paragraph.parentNode; parent?.nodeType === 1; parent = parent.parentNode) {
    const element = parent as XmlElement;
    if (!isWord(element) || !['tc', 'tr', 'tbl', 'body', 'document'].includes(element.localName ?? ''))
      return '目标处于修订、内容控件或其他复杂结构中';
  }
  if (
    children(paragraph).some(
      (child) =>
        !isWord(child, 'pPr') && (!isWord(child, 'r') || children(child).some((item) => !isWord(item, 'rPr') && !isWord(item, 't'))),
    )
  )
    return '目标含域、链接、修订或其他复杂内容';
  if (Array.from(paragraph.getElementsByTagName('*')).some((node) => isWord(node) && /PrChange$/.test(node.localName ?? '')))
    return '目标含格式修订';
  return undefined;
}

export async function wordProtection(zip: JSZip): Promise<string | undefined> {
  if (!zip.file('word/settings.xml')) return undefined;
  const settings = await part(zip, 'word/settings.xml');
  const enabled = (tag: string, attribute: string) =>
    elements(settings, tag).some(
      (node) => isWord(node, tag) && !['0', 'false', 'off'].includes(node.getAttributeNS(node.namespaceURI, attribute) ?? ''),
    );
  if (enabled('documentProtection', 'enforcement')) return '文档限制编辑';
  if (enabled('trackRevisions', 'val')) return '文档开启修订跟踪，不能写入无修订记录的修改';
  return undefined;
}

function runFormat(text: XmlElement): string {
  const run = text.parentNode as XmlElement;
  // Run attributes can also affect semantics; only merge equivalent runs.
  return JSON.stringify([
    Array.from(run.attributes)
      .map((attr) => [attr.name, attr.value])
      .sort(),
    children(run)
      .find((child) => isWord(child, 'rPr'))
      ?.toString(),
  ]);
}

// Repeated characters can place an equally small edit at an earlier offset.
function firstEquivalentStart(current: string, replacement: string, start: number, end: number): number {
  const unchanged = current.length - end;
  const limit = Math.min(unchanged + start, current.length, replacement.length);
  let suffix = unchanged;
  while (suffix < limit && current.at(-suffix - 1) === replacement.at(-suffix - 1)) suffix++;
  return start - (suffix - unchanged);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: Plain Word text must not contain XML controls or layout characters.
const invalidText = /[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/u;

export function replaceWordText(
  paragraph: XmlElement,
  current: string,
  replacement: string,
  start: number,
  end: number,
  insert: string,
): string | undefined {
  if (invalidText.test(replacement)) return '新文本含换行、制表符或无效字符';
  // Common edges are measured in UTF-16, but writes must not split a code point.
  if (/[\ud800-\udbff]/.test(current[start - 1] ?? '')) {
    insert = current[--start] + insert;
  }
  if (/[\udc00-\udfff]/.test(current[end] ?? '')) insert += current[end++];
  let position = 0;
  const spans = children(paragraph)
    .filter((run) => isWord(run, 'r'))
    .flatMap((run) => children(run).filter((node) => isWord(node, 't')))
    .map((node) => {
      const value = node.textContent ?? '';
      const from = position;
      position += value.length;
      return { node, value, from, to: position };
    })
    .filter((span) => span.to > span.from);
  const affected =
    start === end ? spans.filter(({ from, to }) => from <= start && start <= to) : spans.filter(({ from, to }) => from < end && start < to);
  if (!affected.length) return '目标没有可用的普通文本片段';
  const format = runFormat(affected[0].node);
  const leftmost = firstEquivalentStart(current, replacement, start, end);
  const candidates = spans.filter(({ from, to }) => (start === end ? from <= end && leftmost <= to : from < end && leftmost < to));
  if (candidates.some(({ node }) => runFormat(node) !== format)) return '修改跨越不同格式的文本片段，无法确定格式归属';
  const writes = (start === end ? affected.slice(0, 1) : affected).map(({ node, value, from }, index) => ({
    node,
    value: value.slice(0, Math.max(0, start - from)) + (index === 0 ? insert : '') + value.slice(Math.max(0, end - from)),
  }));
  if (writes.some(({ value }) => invalidText.test(value))) return '修改会拆开 Unicode 字符或破坏文本结构';
  for (const { node, value } of writes) {
    if (node.textContent === value) continue;
    node.textContent = value;
    if (/^ | $/.test(value)) node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  }
  return undefined;
}
