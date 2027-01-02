import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { buildRowLayout, type RowLayout, type VirtualRow } from '../../chat/virtual-rows';
import {
  createVirtualScrollStore,
  measureRows,
  preserveAnchorOnRowsChange,
  rowRefCallback,
  scrollViewportToEnd,
  scrollViewportToMessage,
  syncAfterLayout,
  syncStoreSnapshot,
  syncViewport,
  type VirtualScrollOptions,
  type VirtualScrollStore,
} from './virtual-scroll-store';

/** 首帧按估算高度只挂接近视口的少量行，实测后由 syncAfterLayout/ResizeObserver 精确补齐，
 *  避免切会话时先多渲染 6 行再丢弃（每行包含 Markdown 消息块）造成首帧长任务；
 *  视口越高首帧行数按比例增加，避免大窗口首帧底部露空。 */
const INITIAL_ROWS = typeof window === 'undefined' ? 18 : Math.min(24, Math.max(12, Math.ceil(window.innerHeight / 96)));

export interface VirtualChatScroll {
  viewportRef: RefObject<HTMLDivElement | null>;
  layout: RowLayout;
  range: { start: number; end: number };
  atBottom: boolean;
  registerRow: (key: string) => (element: HTMLDivElement | null) => void;
  onScroll: () => void;
  scrollToEnd: () => void;
  scrollToMessage: (messageId: string, align?: 'center' | 'start') => boolean;
}

interface ObserverCallbacks {
  bumpVersion: () => void;
  setAtBottom: (value: boolean) => void;
  setRange: (updater: (prev: { start: number; end: number }) => { start: number; end: number }) => void;
}

function useVirtualObservers(store: VirtualScrollStore, callbacks: ObserverCallbacks): void {
  const { bumpVersion, setAtBottom, setRange } = callbacks;
  useLayoutEffect(() => {
    const el = store.viewportRef.current;
    if (!el) return;
    const rowObserver = new ResizeObserver((entries) => {
      measureRows(
        store,
        entries.map((entry) => entry.target),
        bumpVersion,
      );
    });
    store.observer = rowObserver;
    for (const node of store.rowElements.values()) rowObserver.observe(node);
    const viewportObserver = new ResizeObserver(() => syncViewport(store, setAtBottom, setRange));
    viewportObserver.observe(el);
    return () => {
      rowObserver.disconnect();
      viewportObserver.disconnect();
      store.observer = null;
    };
  }, [store, bumpVersion, setAtBottom, setRange]);
}

/** 长会话虚拟滚动的测量、可见窗口、底部跟随与向上加载锚点保持。 */
export function useVirtualChatScroll(rows: VirtualRow[], options: VirtualScrollOptions): VirtualChatScroll {
  const storeRef = useRef<VirtualScrollStore | null>(null);
  if (!storeRef.current) storeRef.current = createVirtualScrollStore();
  const store = storeRef.current;
  const [version, setVersion] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [range, setRange] = useState(() => ({ start: Math.max(0, rows.length - INITIAL_ROWS), end: rows.length - 1 }));
  const keyIndex = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows]);
  const messageIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => {
      if (!map.has(row.messageId)) map.set(row.messageId, index);
    });
    return map;
  }, [rows]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: store.measured 原地更新，由 version 触发重算
  const layout = useMemo(() => buildRowLayout(rows, store.measured), [rows, version]);
  const keySignature = useMemo(() => rows.map((row) => row.key).join('\u001f'), [rows]);

  useLayoutEffect(() => {
    syncStoreSnapshot(store, rows, keyIndex, messageIndex, layout, options);
  });

  useLayoutEffect(() => {
    const el = store.viewportRef.current;
    if (el) preserveAnchorOnRowsChange(store, el);
    // biome-ignore lint/correctness/useExhaustiveDependencies: keySignature 标记行集合变化，其他数据经 store 读取最新值
  }, [keySignature]);

  useLayoutEffect(() => {
    syncAfterLayout(store, rows, layout, setRange);
  });

  const bumpVersion = useCallback(() => setVersion((value) => value + 1), []);
  useVirtualObservers(store, { bumpVersion, setAtBottom, setRange });

  const registerRow = useCallback((key: string) => rowRefCallback(store, key), [store]);
  const onScroll = useCallback(() => syncViewport(store, setAtBottom, setRange), [store]);
  const scrollToEnd = useCallback(() => scrollViewportToEnd(store, setAtBottom), [store]);
  const scrollToMessage = useCallback(
    (messageId: string, align: 'center' | 'start' = 'center') => scrollViewportToMessage(store, messageId, align, setAtBottom, setRange),
    [store],
  );
  return { viewportRef: store.viewportRef, layout, range, atBottom, registerRow, onScroll, scrollToEnd, scrollToMessage };
}
