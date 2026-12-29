/**
 * core/document/pdf-pages.ts —— PDF 页面级编辑（对标 Stirling-PDF 的本地纯 TS 页面工具箱）。
 *
 * 支持合并、按范围/顺序重排（含重复页）、抽取、删除、按页旋转、页码与英文标识水印。
 * 纯 JS pdf-lib 无原生 canvas 依赖，在隔离 worker_threads 中运行（256MB 内存上限、可取消）。
 * 永不修改源 PDF，结果由调用方另存。
 */
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export interface PdfSourceInput {
  bytes: Uint8Array;
  pages?: string;
}

export interface PdfEditSpec {
  operation: 'merge' | 'reorder' | 'extract' | 'delete' | 'rotate' | 'watermark';
  pages?: string;
  order?: number[];
  degrees?: number;
  rotations?: { page: number; degrees: number }[];
  watermarkText?: string;
  pageNumbers?: boolean;
}

interface PlannedPage {
  doc: PDFDocument;
  index: number;
}

const MAX_SOURCE_PAGES = 3_000;
const MAX_OUTPUT_PAGES = 5_000;
const OPS = new Set<PdfEditSpec['operation']>(['merge', 'reorder', 'extract', 'delete', 'rotate', 'watermark']);

export function parsePageRange(range: string | undefined, pageCount: number): number[] {
  const raw = (range ?? '').trim();
  if (!raw || raw.toLowerCase() === 'all') return Array.from({ length: pageCount }, (_, i) => i + 1);
  const out: number[] = [];
  for (const part of raw.split(',')) {
    const segment = part.trim();
    const match = /^(\d+)(?:-(\d+))?$/.exec(segment);
    if (!match) throw new Error(`无法识别的页码段“${segment || raw}”，支持如 1,3-5`);
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (from < 1 || to < from || to > pageCount) throw new Error(`页码段“${segment}”超出有效范围 1–${pageCount}`);
    for (let p = from; p <= to; p++) {
      out.push(p);
      if (out.length > MAX_OUTPUT_PAGES) throw new Error(`展开后的页数超过 ${MAX_OUTPUT_PAGES} 页上限`);
    }
  }
  return out;
}

function validAngle(value: unknown): number {
  const angle = Number(value);
  if (!Number.isFinite(angle) || angle % 90 !== 0) throw new Error('旋转角度必须是 90 的整数倍（如 90、180、270、-90）');
  return ((angle % 360) + 360) % 360;
}

async function loadSource(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (doc.getPageCount() > MAX_SOURCE_PAGES) throw new Error(`单个 PDF 超过 ${MAX_SOURCE_PAGES} 页上限`);
    return doc;
  } catch (error) {
    if (error instanceof Error && error.message.includes('上限')) throw error;
    throw new Error('PDF 已加密、损坏或包含无法解析的结构，请先解除密码保护');
  }
}

function indicesForOrder(order: number[], total: number): number[] {
  if (order.length > MAX_OUTPUT_PAGES) throw new Error(`order 长度超过 ${MAX_OUTPUT_PAGES} 上限`);
  if (order.some((n) => !Number.isInteger(n) || n < 1 || n > total)) throw new Error(`order 中的页码必须在 1–${total} 之间`);
  return order.map((n) => n - 1);
}

/** 把计划页列表按相邻同源段分组拷入新文档，兼顾批量速度与非连续重排。 */
async function appendPlanned(out: PDFDocument, plan: PlannedPage[]): Promise<void> {
  let start = 0;
  while (start < plan.length) {
    let end = start + 1;
    while (end < plan.length && plan[end].doc === plan[start].doc) end++;
    const pages = await out.copyPages(
      plan[start].doc,
      plan.slice(start, end).map((item) => item.index),
    );
    for (const page of pages) out.addPage(page);
    start = end;
  }
}

function planOf(docs: PDFDocument[], spec: PdfEditSpec, files: PdfSourceInput[]): PlannedPage[] {
  if (spec.operation === 'merge') {
    const merged: PlannedPage[] = [];
    for (let i = 0; i < docs.length; i++)
      for (const p of parsePageRange(files[i].pages, docs[i].getPageCount())) merged.push({ doc: docs[i], index: p - 1 });
    if (!Array.isArray(spec.order) || !spec.order.length) return merged;
    return indicesForOrder(spec.order, merged.length).map((pos) => merged[pos]);
  }
  const count = docs[0].getPageCount();
  const all = Array.from({ length: count }, (_, i) => i);
  let indices = all;
  if (spec.operation === 'delete') {
    const drop = new Set(parsePageRange(spec.pages, count).map((n) => n - 1));
    indices = all.filter((i) => !drop.has(i));
    if (!indices.length) throw new Error('不能删除全部页面，请保留至少一页');
  } else if (spec.operation !== 'rotate' && spec.operation !== 'watermark') {
    indices = spec.order?.length ? indicesForOrder(spec.order, count) : parsePageRange(spec.pages, count).map((n) => n - 1);
  }
  return indices.map((index) => ({ doc: docs[0], index }));
}

function rotationTargets(spec: PdfEditSpec, outCount: number): Map<number, number> {
  const map = new Map<number, number>();
  if (spec.operation === 'rotate') {
    const angle = validAngle(spec.degrees ?? 90);
    for (const p of parsePageRange(spec.pages, outCount)) map.set(p, angle);
  }
  for (const item of (spec.rotations ?? []).slice(0, MAX_OUTPUT_PAGES)) {
    if (!item || !Number.isInteger(item.page) || item.page < 1 || item.page > outCount)
      throw new Error('rotations.page 必须是结果页范围内（从 1 开始）的整数');
    map.set(item.page, (map.get(item.page) ?? 0) + validAngle(item.degrees));
  }
  return map;
}

async function decoratePages(out: PDFDocument, spec: PdfEditSpec): Promise<void> {
  const text = spec.watermarkText?.trim() ?? '';
  if (!spec.pageNumbers && !text) return;
  if (text.length > 60) throw new Error('水印文字最长 60 个字符');
  const regular = await out.embedFont(StandardFonts.Helvetica);
  const bold = text ? await out.embedFont(StandardFonts.HelveticaBold) : regular;
  if (text)
    try {
      bold.encodeText(text);
    } catch {
      throw new Error('文字水印暂支持英文/数字标识（WinAnsi 字符），中文水印请后续配合字体嵌入或 LibreOffice');
    }
  const pages = out.getPages();
  const wmTargets = spec.operation === 'watermark' && spec.pages ? new Set(parsePageRange(spec.pages, pages.length)) : null;
  pages.forEach((page, i) => {
    const { width, height } = page.getSize();
    if (text && (!wmTargets || wmTargets.has(i + 1))) {
      const size = Math.min(56, Math.max(18, Math.floor(width / Math.max(6, text.length * 0.7))));
      page.drawText(text, {
        x: Math.max(10, width * 0.12),
        y: Math.max(20, height * 0.45),
        size,
        font: bold,
        color: rgb(0.55, 0.55, 0.6),
        opacity: 0.16,
        rotate: degrees(35),
      });
    }
    if (spec.pageNumbers) {
      const label = `Page ${i + 1} / ${pages.length}`;
      page.drawText(label, {
        x: Math.max(12, width / 2 - label.length * 2.6),
        y: 18,
        size: 10,
        font: regular,
        color: rgb(0.35, 0.35, 0.4),
      });
    }
  });
}

export async function editPdfBytes(files: PdfSourceInput[], spec: PdfEditSpec): Promise<{ bytes: Buffer; pageCount: number }> {
  if (!OPS.has(spec?.operation)) throw new Error('operation 必须是 merge / reorder / extract / delete / rotate / watermark');
  if (!Array.isArray(files) || files.length < 1 || files.length > 10) throw new Error('PDF 来源文件数量需为 1–10 个');
  if (spec.operation === 'merge' && files.length < 2) throw new Error('合并 PDF 至少需要 2 个源文件');
  const docs = await Promise.all(files.map((item) => loadSource(item.bytes)));
  if (spec.operation !== 'merge' && docs.length !== 1) throw new Error('该操作只接受 1 个 PDF 源文件；如需多文件请使用 merge');
  const out = await PDFDocument.create();
  await appendPlanned(out, planOf(docs, spec, files));
  for (const [pageNumber, angle] of rotationTargets(spec, out.getPageCount()))
    out.getPage(pageNumber - 1).setRotation(degrees((out.getPage(pageNumber - 1).getRotation().angle + angle) % 360));
  await decoratePages(out, spec);
  if (out.getPageCount() < 1 || out.getPageCount() > MAX_OUTPUT_PAGES) throw new Error(`结果页数需为 1–${MAX_OUTPUT_PAGES} 页`);
  out.setProducer('maharness pdf-lib');
  const bytes = Buffer.from(await out.save());
  await PDFDocument.load(bytes);
  return { bytes, pageCount: out.getPageCount() };
}
