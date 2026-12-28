import {
  buildRowLayout,
  estimateRowHeight,
  indexAtOffset,
  visibleRowRange,
  type RowLayout,
  type VirtualRow,
} from '../../chat/virtual-rows';

const VIRTUAL_OVERSCAN = 6;
const BOTTOM_THRESHOLD = 48;

export interface VirtualScrollOptions {
  outlineAnchors?: string[];
  onOutlineActiveChange?: (anchorId: string | null) => void;
}

export interface VirtualScrollStore {
  viewportRef: { current: HTMLDivElement | null };
  measured: Map<string, number>;
  rowElements: Map<string, HTMLElement>;
  observer: ResizeObserver | null;
  callbacks: Map<string, (element: HTMLDivElement | null) => void>;
  scrollTop: number;
  atBottom: boolean;
  initialized: boolean;
  prevRows: VirtualRow[] | null;
  prevLayout: RowLayout | null;
  rows: VirtualRow[];
  keyIndex: Map<string, number>;
  messageIndex: Map<string, number>;
  layout: RowLayout;
  options: VirtualScrollOptions;
  lastOutline: string | null | undefined;
}

export function createVirtualScrollStore(): VirtualScrollStore {
  return {
    viewportRef: { current: null },
    measured: new Map(),
    rowElements: new Map(),
    observer: null,
    callbacks: new Map(),
    scrollTop: 0,
    atBottom: true,
    initialized: false,
    prevRows: null,
    prevLayout: null,
    rows: [],
    keyIndex: new Map(),
    messageIndex: new Map(),
    layout: { prefix: [], heights: [], total: 0 },
    options: {},
    lastOutline: undefined,
  };
}

function sameRange(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start === b.start && a.end === b.end;
}

export function syncStoreSnapshot(
  store: VirtualScrollStore,
  rows: VirtualRow[],
  keyIndex: Map<string, number>,
  messageIndex: Map<string, number>,
  layout: RowLayout,
  options: VirtualScrollOptions,
): void {
  store.rows = rows;
  store.keyIndex = keyIndex;
  store.messageIndex = messageIndex;
  store.layout = layout;
  store.options = options;
}

function notifyOutline(store: VirtualScrollStore): void {
  const el = store.viewportRef.current;
  const anchors = store.options.outlineAnchors ?? [];
  let active: string | null = null;
  if (el && anchors.length) {
    const readingLine = store.scrollTop + el.clientHeight * 0.5;
    for (const anchor of anchors) {
      const index = store.messageIndex.get(anchor);
      if (index === undefined) continue;
      if (store.layout.prefix[index] <= readingLine) active = anchor;
    }
  }
  if (store.lastOutline === active) return;
  store.lastOutline = active;
  store.options.onOutlineActiveChange?.(active);
}

export function syncViewport(
  store: VirtualScrollStore,
  setAtBottom: (value: boolean) => void,
  setRange: (updater: (prev: { start: number; end: number }) => { start: number; end: number }) => void,
): void {
  const el = store.viewportRef.current;
  if (!el) return;
  store.scrollTop = el.scrollTop;
  const near = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD;
  if (store.atBottom !== near) {
    store.atBottom = near;
    setAtBottom(near);
  }
  const next = visibleRowRange(store.layout, el.scrollTop, el.clientHeight, VIRTUAL_OVERSCAN);
  setRange((prev) => (sameRange(prev, next) ? prev : next));
  notifyOutline(store);
}

export function measureRows(store: VirtualScrollStore, targets: Element[], onChange: () => void): void {
  let changed = false;
  let deltaAbove = 0;
  const first = indexAtOffset(store.layout, store.scrollTop);
  for (const target of targets) {
    const el = target as HTMLElement;
    const key = el.dataset.virtualKey;
    if (!key) continue;
    const height = el.getBoundingClientRect().height;
    if (height <= 0) continue;
    const prev = store.measured.get(key);
    if (prev !== undefined && Math.abs(prev - height) <= 0.5) continue;
    store.measured.set(key, height);
    changed = true;
    const index = store.keyIndex.get(key);
    if (index !== undefined && index < first) {
      const row = store.rows[index];
      deltaAbove += height - (prev ?? (row ? estimateRowHeight(row) : height));
    }
  }
  if (!changed) return;
  const el = store.viewportRef.current;
  if (el && !store.atBottom && deltaAbove !== 0) {
    el.scrollTop += deltaAbove;
    store.scrollTop = el.scrollTop;
  }
  onChange();
}

function setRowElement(store: VirtualScrollStore, key: string, element: HTMLDivElement | null): void {
  const previous = store.rowElements.get(key);
  if (previous) store.observer?.unobserve(previous);
  if (element) {
    store.rowElements.set(key, element);
    store.observer?.observe(element);
  } else {
    store.rowElements.delete(key);
  }
}

export function rowRefCallback(store: VirtualScrollStore, key: string): (element: HTMLDivElement | null) => void {
  let callback = store.callbacks.get(key);
  if (!callback) {
    callback = (element: HTMLDivElement | null) => setRowElement(store, key, element);
    store.callbacks.set(key, callback);
  }
  return callback;
}

function resolveAnchor(
  prevRows: VirtualRow[],
  prevLayout: RowLayout,
  prevScroll: number,
  nextKeyIndex: Map<string, number>,
): { anchorIndex: number; nextIndex: number } | null {
  const start = indexAtOffset(prevLayout, prevScroll);
  for (let index = start; index < prevRows.length; index++) {
    const row = prevRows[index];
    if (row.kind !== 'user' && row.kind !== 'run') continue;
    const nextIndex = nextKeyIndex.get(row.key);
    if (nextIndex !== undefined) return { anchorIndex: index, nextIndex };
  }
  return null;
}

/** 行集合变化（前插/追加）时保持当前阅读锚点；在底部则继续贴底。 */
export function preserveAnchorOnRowsChange(store: VirtualScrollStore, el: HTMLDivElement): void {
  if (!store.initialized) {
    store.initialized = true;
    el.scrollTop = el.scrollHeight;
    store.scrollTop = el.scrollTop;
    return;
  }
  if (store.atBottom || !store.prevRows || !store.prevLayout || !store.layout.prefix.length) {
    if (store.atBottom) {
      el.scrollTop = el.scrollHeight;
      store.scrollTop = el.scrollTop;
    }
    return;
  }
  const prevScroll = store.scrollTop;
  const prevRows = store.prevRows;
  const prevLayout = store.prevLayout;
  const anchor = resolveAnchor(prevRows, prevLayout, prevScroll, store.keyIndex);
  if (!anchor) return;
  const { anchorIndex, nextIndex } = anchor;
  const anchorRelative = prevLayout.prefix[anchorIndex] - prevScroll;
  const max = Math.max(0, store.layout.total - el.clientHeight);
  el.scrollTop = Math.max(0, Math.min(max, store.layout.prefix[nextIndex] - anchorRelative));
  store.scrollTop = el.scrollTop;
}

export function syncAfterLayout(
  store: VirtualScrollStore,
  rows: VirtualRow[],
  layout: RowLayout,
  setRange: (updater: (prev: { start: number; end: number }) => { start: number; end: number }) => void,
): void {
  const el = store.viewportRef.current;
  if (el && store.initialized) {
    if (store.atBottom) {
      el.scrollTop = el.scrollHeight;
      store.scrollTop = el.scrollTop;
    }
    const next = visibleRowRange(store.layout, store.scrollTop, el.clientHeight, VIRTUAL_OVERSCAN);
    setRange((prev) => (sameRange(prev, next) ? prev : next));
    notifyOutline(store);
  }
  store.prevRows = rows;
  store.prevLayout = layout;
}

export function scrollViewportToEnd(store: VirtualScrollStore, setAtBottom: (value: boolean) => void): void {
  const el = store.viewportRef.current;
  if (!el) return;
  store.atBottom = true;
  setAtBottom(true);
  el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
}

export function scrollViewportToMessage(
  store: VirtualScrollStore,
  messageId: string,
  align: 'center' | 'start',
  setAtBottom: (value: boolean) => void,
  setRange: (value: { start: number; end: number }) => void,
): boolean {
  const el = store.viewportRef.current;
  const index = store.messageIndex.get(messageId);
  if (!el || index === undefined) return false;
  const layout = store.layout;
  const height = layout.heights[index] ?? 0;
  const raw = align === 'center' ? layout.prefix[index] + height / 2 - el.clientHeight / 2 : layout.prefix[index];
  const max = Math.max(0, layout.total - el.clientHeight);
  store.atBottom = false;
  setAtBottom(false);
  el.scrollTop = Math.max(0, Math.min(max, raw));
  store.scrollTop = el.scrollTop;
  setRange(visibleRowRange(layout, el.scrollTop, el.clientHeight, VIRTUAL_OVERSCAN));
  return true;
}

export { buildRowLayout };
