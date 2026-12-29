import type { PdfPagesRequest } from '../../material-api';

export interface PageItem {
  uid: string;
  sourcePage: number;
  rotation: number;
  removed: boolean;
}

export interface PlanExtras {
  watermarkText?: string;
  pageNumbers?: boolean;
  mergeSourceIds?: string[];
}

export const MAX_THUMB_BATCH = 60;

export function initPageItems(pageCount: number): PageItem[] {
  return Array.from({ length: pageCount }, (_, i) => ({ uid: `p${i + 1}`, sourcePage: i + 1, rotation: 0, removed: false }));
}

export function movePageItem(items: PageItem[], fromIndex: number, toIndex: number): PageItem[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) return items;
  const next = [...items];
  const [picked] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, picked);
  return next;
}

export function toggleRemoved(items: PageItem[], uids: ReadonlySet<string>, force?: boolean): PageItem[] {
  return items.map((item) => (uids.has(item.uid) ? { ...item, removed: force ?? !item.removed } : item));
}

export function rotateItems(items: PageItem[], uids: ReadonlySet<string>, delta = 90): PageItem[] {
  return items.map((item) => (uids.has(item.uid) ? { ...item, rotation: (item.rotation + delta) % 360 } : item));
}

export function parsePageRangeText(text: string, pageCount: number): number[] {
  const raw = text.trim();
  if (!raw || raw.toLowerCase() === 'all') return Array.from({ length: pageCount }, (_, i) => i + 1);
  const result: number[] = [];
  for (const part of raw.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`无法识别的页码段“${part.trim()}”`);
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to < from || to > pageCount) throw new Error(`页码段“${part.trim()}”超出 1–${pageCount}`);
    for (let p = from; p <= to; p++) result.push(p);
  }
  return result;
}

export function applyRangeAsOrder(rangeText: string, pageCount: number): PageItem[] {
  const pages = parsePageRangeText(rangeText, pageCount);
  return pages.map((page, index) => ({ uid: `p${page}-r${index}`, sourcePage: page, rotation: 0, removed: false }));
}

/** 由当前页面序列生成后端 reorder 请求：被移除页从 order 剔除，rotation 映射到结果页（1-based）。 */
export function buildReorderSpec(items: PageItem[], extras: PlanExtras = {}): PdfPagesRequest {
  const kept = items.filter((item) => !item.removed);
  if (!kept.length) throw new Error('至少要保留 1 页（当前全部被标记删除）');
  const rotations = kept
    .map((item, index) => ({ page: index + 1, degrees: ((item.rotation % 360) + 360) % 360 }))
    .filter((r) => r.degrees !== 0);
  return {
    operation: 'reorder',
    order: kept.map((item) => item.sourcePage),
    ...(rotations.length ? { rotations } : {}),
    ...(extras.watermarkText?.trim() ? { watermarkText: extras.watermarkText.trim() } : {}),
    ...(extras.pageNumbers ? { pageNumbers: true } : {}),
  };
}
