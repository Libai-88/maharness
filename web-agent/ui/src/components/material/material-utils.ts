import type { DocumentContent } from '../../material-api';

export type MaterialBlock = DocumentContent['blocks'][number];

export type BlockKind = 'heading' | 'paragraph' | 'table' | 'formula' | 'image' | 'list' | 'other';

/** 引文块头右侧的块符（纯排版符号，aria-hidden） */
export const BLOCK_MARKS: Record<BlockKind, string> = {
  heading: '§',
  paragraph: '¶',
  table: '▦',
  formula: 'ƒ',
  image: '◫',
  list: '·',
  other: '…',
};

export function blockKind(block: MaterialBlock): BlockKind {
  if (block.type === 'heading') return 'heading';
  if (block.type === 'table' || block.rows) return 'table';
  if (block.formula) return 'formula';
  if (block.image) return 'image';
  if (block.type === 'listItem') return 'list';
  if (block.text) return 'paragraph';
  return 'other';
}

export function blockMark(block: MaterialBlock): string {
  return BLOCK_MARKS[blockKind(block)];
}

/** 出处键：同一页 / 同一幻灯片 / 同一单元格视为同一出处；无出处的块不连笺 */
export function anchorKey(block: MaterialBlock): string | null {
  const { page, slide, sheet, cell } = block.anchor;
  if (page) return `page:${page}`;
  if (slide) return `slide:${slide}`;
  if (sheet) return `sheet:${sheet}:${cell ?? ''}`;
  return null;
}

/** 逐块标记是否承接上一块同一出处（用于同出处连笺） */
export function markContinuations(blocks: MaterialBlock[]): boolean[] {
  let previous: string | null = null;
  return blocks.map((block) => {
    const key = anchorKey(block);
    const continuation = key !== null && key === previous;
    previous = key;
    return continuation;
  });
}

export const MAX_QUOTE_CHARS = 8000;

export function clampQuote(text: string): string {
  return text.slice(0, MAX_QUOTE_CHARS);
}

/** 已读进度 0–1，total 未知或非法时为 0 */
export function readProgress(shown: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, Math.max(0, shown / total));
}

/** PDF 页码游标：[left%, width%]；总页数未知时返回 null */
export function pageCursor(page: number, numPages: number | undefined): { left: number; width: number } | null {
  if (!numPages || numPages <= 0) return null;
  const clamped = Math.min(Math.max(1, page), numPages);
  return { left: ((clamped - 1) / numPages) * 100, width: (1 / numPages) * 100 };
}
