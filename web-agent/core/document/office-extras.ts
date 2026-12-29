/**
 * core/document/office-extras.ts —— OOXML 深度内容提取：标题层级、超链接、批注线程、脚注尾注、PPT 演讲者备注。
 *
 * 全部读取都在隔离 worker 内进行；XML 解析复用带实体声明拒绝与大小上限的 ooxml.part。
 * 外链仅放行 http/https/mailto，绝不返回 javascript:/file: 等危险目标。
 */
import type JSZip from 'jszip';
import { elements, part, type XmlDoc, type XmlElement } from './ooxml';
import { wordText } from './word';
import type { DocumentComment, DocumentLink, DocumentNote } from './document-types';

const MAX_ITEMS = 2_000;
const MAX_TEXT = 4_000;

/** 属性名与命名空间前缀无关取值（兼容 w:id / r:id / w14:paraId 等）。 */
function attr(node: XmlElement, local: string): string {
  const found = Array.from(node.attributes).find((item) => item.localName === local || item.name === local);
  return found?.value ?? '';
}

function relId(node: XmlElement): string {
  const found = Array.from(node.attributes).find(
    (item) => item.localName === 'id' && (item.name.startsWith('r:') || (item.namespaceURI ?? '').includes('relationships')),
  );
  return found?.value ?? '';
}

export function headingLevelOf(node: XmlElement): number | undefined {
  const style = elements(node, 'pStyle')[0];
  const raw = style ? attr(style, 'val').trim() : '';
  const named = /^(?:heading|标题)\s*([1-6])$/i.exec(raw);
  if (named) return Number(named[1]);
  if (/^[1-6]$/.test(raw)) return Number(raw);
  const outline = elements(node, 'outlineLvl')[0];
  const level = outline ? Number(attr(outline, 'val')) : Number.NaN;
  if (Number.isInteger(level) && level >= 0 && level <= 8) return level + 1;
  return undefined;
}

async function relMapOf(zip: JSZip, relPath: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!zip.file(relPath)) return map;
  const rels = await part(zip, relPath);
  for (const rel of elements(rels, 'Relationship').slice(0, MAX_ITEMS)) {
    const target = attr(rel, 'Target');
    if (/^(https?:\/\/|mailto:)/i.test(target) && target.length <= 2_000) map.set(attr(rel, 'Id'), target);
  }
  return map;
}

function linksOfParagraph(node: XmlElement, rels: Map<string, string>): DocumentLink[] {
  const links: DocumentLink[] = [];
  for (const link of elements(node, 'hyperlink').slice(0, 10)) {
    const href = rels.get(relId(link));
    if (!href) continue;
    const text =
      elements(link, 't')
        .map((t) => t.textContent ?? '')
        .join('')
        .trim() || href;
    if (!links.some((item) => item.href === href && item.text === text.slice(0, 300))) {
      links.push({ text: text.slice(0, 300), href });
    }
  }
  return links;
}

async function readNotePart(zip: JSZip, path: string, kind: DocumentNote['kind']): Promise<Map<string, DocumentNote>> {
  const map = new Map<string, DocumentNote>();
  if (!zip.file(path)) return map;
  const doc = await part(zip, path);
  for (const node of elements(doc, kind).slice(0, MAX_ITEMS)) {
    const type = attr(node, 'type');
    const id = attr(node, 'id');
    if (!id || type === 'separator' || type === 'continuationSeparator' || Number(id) < 0) continue;
    const text = elements(node, 'p')
      .map((p) => wordText(p))
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, MAX_TEXT);
    if (text) map.set(id, { kind, id, text });
  }
  return map;
}

async function notesForParagraphs(zip: JSZip, nodes: XmlElement[]): Promise<Map<string, DocumentNote[]>> {
  const footnotes = await readNotePart(zip, 'word/footnotes.xml', 'footnote');
  const endnotes = await readNotePart(zip, 'word/endnotes.xml', 'endnote');
  const result = new Map<string, DocumentNote[]>();
  if (!footnotes.size && !endnotes.size) return result;
  nodes.forEach((node, index) => {
    const notes: DocumentNote[] = [];
    for (const ref of elements(node, 'footnoteReference').slice(0, 10)) {
      const note = footnotes.get(attr(ref, 'id'));
      if (note) notes.push(note);
    }
    for (const ref of elements(node, 'endnoteReference').slice(0, 10)) {
      const note = endnotes.get(attr(ref, 'id'));
      if (note) notes.push(note);
    }
    if (notes.length) result.set(`word/document.xml#${index}`, notes.slice(0, 20));
  });
  return result;
}

function paragraphIndexOf(anchor: XmlElement, nodes: XmlElement[]): number {
  for (let parent = anchor.parentNode; parent && (parent as XmlElement).nodeType === 1; parent = parent.parentNode) {
    const el = parent as XmlElement;
    if (el.localName === 'p') return nodes.indexOf(el);
  }
  return -1;
}

interface ParsedComments {
  list: DocumentComment[];
  paraToId: Map<string, string>;
}

async function parseCommentList(zip: JSZip): Promise<ParsedComments> {
  const cdoc = await part(zip, 'word/comments.xml');
  const paraToId = new Map<string, string>();
  const list: DocumentComment[] = [];
  for (const node of elements(cdoc, 'comment').slice(0, MAX_ITEMS)) {
    const id = attr(node, 'id');
    const ps = elements(node, 'p');
    const text = ps
      .map((p) => wordText(p))
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, MAX_TEXT);
    if (!id || !text) continue;
    const paraId = ps.length ? attr(ps[ps.length - 1], 'paraId') : '';
    if (paraId) paraToId.set(paraId, id);
    list.push({
      id,
      text,
      ...(attr(node, 'author') ? { author: attr(node, 'author').slice(0, 80) } : {}),
      ...(attr(node, 'date') ? { date: attr(node, 'date').slice(0, 40) } : {}),
    });
  }
  return { list, paraToId };
}

async function applyThreadParents(zip: JSZip, list: DocumentComment[], paraToId: Map<string, string>): Promise<void> {
  if (!zip.file('word/commentsExtended.xml')) return;
  const ext = await part(zip, 'word/commentsExtended.xml');
  const parents = new Map(elements(ext, 'commentEx').map((ex) => [attr(ex, 'paraId'), attr(ex, 'paraIdParent')]));
  const idToPara = new Map([...paraToId.entries()].map(([p, id]) => [id, p]));
  for (const item of list) {
    const parentId = paraToId.get(parents.get(idToPara.get(item.id) ?? '') ?? '');
    if (parentId && parentId !== item.id) item.parentId = parentId;
  }
}

function anchorComments(doc: XmlDoc, nodes: XmlElement[], list: DocumentComment[]) {
  const byBlock = new Map<string, DocumentComment[]>();
  const anchors = new Map<string, number>();
  for (const start of elements(doc, 'commentRangeStart')) {
    const idx = paragraphIndexOf(start, nodes);
    if (idx >= 0 && !anchors.has(attr(start, 'id'))) anchors.set(attr(start, 'id'), idx);
  }
  for (const item of list) {
    const idx = anchors.get(item.id);
    if (idx !== undefined) item.blockId = `word/document.xml#${idx}`;
  }
  const byId = new Map(list.map((item) => [item.id, item]));
  for (const item of list) {
    let cursor: DocumentComment | undefined = item;
    for (let depth = 0; depth < 8 && cursor && !cursor.blockId; depth++) cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    if (cursor?.blockId) item.blockId = cursor.blockId;
  }
  for (const item of list) {
    if (item.blockId) byBlock.set(item.blockId, [...(byBlock.get(item.blockId) ?? []), item]);
  }
  return { byBlock, orphan: list.filter((item) => !item.blockId) };
}

async function readComments(zip: JSZip, doc: XmlDoc, nodes: XmlElement[], warnings: string[]) {
  const empty = { byBlock: new Map<string, DocumentComment[]>(), orphan: [] as DocumentComment[], count: 0 };
  if (!zip.file('word/comments.xml')) return empty;
  try {
    const { list, paraToId } = await parseCommentList(zip);
    await applyThreadParents(zip, list, paraToId);
    const { byBlock, orphan } = anchorComments(doc, nodes, list);
    if (list.length) warnings.push(`文档包含 ${list.length} 条批注（已附在对应段落来源下）`);
    return { byBlock, orphan, count: list.length };
  } catch {
    warnings.push('批注部件解析失败，已跳过批注内容');
    return empty;
  }
}

export async function extractDocxExtras(
  zip: JSZip,
  doc: XmlDoc,
  nodes: XmlElement[],
  warnings: string[],
): Promise<{
  links: Map<string, DocumentLink[]>;
  notes: Map<string, DocumentNote[]>;
  comments: Map<string, DocumentComment[]>;
  orphanComments: DocumentComment[];
  trackedChanges: number;
}> {
  const rels = await relMapOf(zip, 'word/_rels/document.xml.rels');
  const links = new Map<string, DocumentLink[]>();
  nodes.forEach((node, index) => {
    const found = linksOfParagraph(node, rels);
    if (found.length) links.set(`word/document.xml#${index}`, found);
  });
  const notes = await notesForParagraphs(zip, nodes).catch(() => new Map<string, DocumentNote[]>());
  const comments = await readComments(zip, doc, nodes, warnings);
  const trackedChanges = elements(doc, 'ins').length + elements(doc, 'del').length;
  return {
    links,
    notes,
    comments: comments.byBlock,
    orphanComments: comments.orphan,
    trackedChanges,
  };
}

/** PPTX 演讲者备注：解析当前 slide 的 notesSlide 关系，排除页码/页脚占位框。 */
export async function slideNotes(zip: JSZip, relationships: XmlDoc | null): Promise<string> {
  const rels = relationships ? elements(relationships, 'Relationship') : [];
  const relation = rels.find(
    (r) =>
      r.getAttribute('TargetMode') !== 'External' &&
      (r.getAttribute('Type')?.endsWith('/notesSlide') || /^\.\.\/notesSlides\/notesSlide\d+\.xml$/.test(r.getAttribute('Target') ?? '')),
  );
  const target = relation?.getAttribute('Target') ?? '';
  const match = /^\.\.\/notesSlides\/(notesSlide\d+\.xml)$/.exec(target);
  if (!match) return '';
  const name = `ppt/notesSlides/${match[1]}`;
  if (!zip.file(name)) return '';
  try {
    const doc = await part(zip, name);
    const texts: string[] = [];
    for (const txBody of elements(doc, 'txBody')) {
      const holder = txBody.parentNode as XmlElement | null;
      const phType = holder ? elements(holder, 'ph').map((ph) => ph.getAttribute('type') ?? '')[0] : '';
      if (phType && ['sldNum', 'hdr', 'ftr', 'dt'].includes(phType)) continue;
      const text = elements(txBody, 'p')
        .map((p) =>
          elements(p, 't')
            .map((t) => t.textContent ?? '')
            .join(''),
        )
        .filter(Boolean)
        .join('\n')
        .trim();
      if (text) texts.push(text);
    }
    return texts.join('\n\n').slice(0, 8_000);
  } catch {
    return '';
  }
}
