import { anchorMessageId, type ChatMarkerItem, type ChatRun, type ChatTimelineItem, type ChatTurn } from './model';

/** 时间线行数超过该阈值才启用虚拟滚动：短会话保持完整 DOM，保护既有跳转/大纲/E2E 语义。 */
export const VIRTUAL_ROW_THRESHOLD = 80;

export type VirtualRow =
  | { key: 'load-earlier'; kind: 'header'; messageId: 'load-earlier'; scrollAnchor: false }
  | { key: string; kind: 'marker'; messageId: string; scrollAnchor: false; marker: ChatMarkerItem }
  | { key: string; kind: 'user'; messageId: string; scrollAnchor: true; turn: ChatTurn }
  | { key: string; kind: 'run'; messageId: string; scrollAnchor: false; turn: ChatTurn; run: ChatRun };

const HEADER_ROW: VirtualRow = { key: 'load-earlier', kind: 'header', messageId: 'load-earlier', scrollAnchor: false };
let prevRows = new Map<string, VirtualRow>();

function sameVirtualRow(prev: VirtualRow, next: VirtualRow): boolean {
  if (prev.kind !== next.kind || prev.messageId !== next.messageId) return false;
  if (prev.kind === 'marker' && next.kind === 'marker') return prev.marker === next.marker;
  if (prev.kind === 'user' && next.kind === 'user') return prev.turn.user === next.turn.user;
  if (prev.kind === 'run' && next.kind === 'run') return prev.run === next.run && prev.turn.user === next.turn.user;
  return prev.kind === 'header';
}

function reuseVirtualRow(from: Map<string, VirtualRow>, into: Map<string, VirtualRow>, candidate: VirtualRow): VirtualRow {
  const prev = from.get(candidate.key);
  const result = prev && sameVirtualRow(prev, candidate) ? prev : candidate;
  into.set(candidate.key, result);
  return result;
}

/** 把聊天时间线拍平成虚拟行；一行一个可独立定位/测量的消息块。 */
export function buildVirtualRows(timeline: ChatTimelineItem[], hasEarlierMessages: boolean): VirtualRow[] {
  const rows: VirtualRow[] = [];
  const nextRows = new Map<string, VirtualRow>();
  const from = prevRows;
  const keep = (candidate: VirtualRow): VirtualRow => reuseVirtualRow(from, nextRows, candidate);
  if (hasEarlierMessages) rows.push(HEADER_ROW);
  for (const item of timeline) {
    if (item.kind === 'marker') {
      rows.push(keep({ key: `marker:${item.id}`, kind: 'marker', messageId: item.id, scrollAnchor: false, marker: item }));
      continue;
    }
    if (item.user) {
      rows.push(keep({ key: `user:${item.user.id}`, kind: 'user', messageId: item.user.id, scrollAnchor: true, turn: item }));
    }
    for (const run of item.runs) {
      const messageId = anchorMessageId(run.message);
      rows.push(keep({ key: `run:${run.id}`, kind: 'run', messageId, scrollAnchor: false, turn: item, run }));
    }
  }
  prevRows = nextRows;
  return rows;
}

/** 尚未实测时的高度估算（实际高度由 ResizeObserver 回填）。 */
export function estimateRowHeight(row: VirtualRow): number {
  switch (row.kind) {
    case 'header':
      return 56;
    case 'marker':
      return 40;
    case 'user':
      return row.turn.user?.images?.length ? 220 : 86;
    default:
      return 200;
  }
}

export interface RowLayout {
  prefix: number[];
  heights: number[];
  total: number;
}

export function buildRowLayout(rows: VirtualRow[], measured: ReadonlyMap<string, number>): RowLayout {
  const prefix: number[] = [];
  const heights: number[] = [];
  let total = 0;
  for (const row of rows) {
    prefix.push(total);
    const height = measured.get(row.key) ?? estimateRowHeight(row);
    heights.push(height);
    total += height;
  }
  return { prefix, heights, total };
}

/** 二分找到 scrollTop 对应的首个可见行。 */
export function indexAtOffset(layout: RowLayout, scrollTop: number): number {
  const { prefix, heights } = layout;
  let low = 0;
  let high = prefix.length - 1;
  let found = prefix.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (prefix[mid] + heights[mid] > scrollTop) {
      found = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return Math.max(0, found);
}

export function visibleRowRange(layout: RowLayout, scrollTop: number, viewportHeight: number, overscan: number) {
  const count = layout.prefix.length;
  if (!count) return { start: 0, end: -1 };
  const viewEnd = scrollTop + Math.max(1, viewportHeight);
  let end = indexAtOffset(layout, viewEnd);
  while (end + 1 < count && layout.prefix[end + 1] < viewEnd) end++;
  return {
    start: Math.max(0, indexAtOffset(layout, scrollTop) - overscan),
    end: Math.min(count - 1, end + overscan),
  };
}
