import { describe, expect, it } from 'vitest';
import {
  anchorKey,
  blockKind,
  blockMark,
  clampQuote,
  markContinuations,
  MAX_QUOTE_CHARS,
  pageCursor,
  readProgress,
  type MaterialBlock,
} from './material-utils';

const anchor = { version: 'v1', blockId: 'b' };

function block(id: string, patch: Partial<MaterialBlock> = {}): MaterialBlock {
  return { id, type: 'paragraph', anchor: { ...anchor, blockId: id }, text: '内容', ...patch };
}

describe('material-utils', () => {
  it('blockKind 依标题 / 表格 / 公式 / 图片 / 列表 / 段落 / 其他分辨', () => {
    expect(blockKind(block('a', { type: 'heading' }))).toBe('heading');
    expect(blockKind(block('b', { rows: [['1']] }))).toBe('table');
    expect(blockKind(block('c', { formula: 'R^2' }))).toBe('formula');
    expect(blockKind(block('d', { image: 'data:,' }))).toBe('image');
    expect(blockKind(block('e', { type: 'listItem' }))).toBe('list');
    expect(blockKind(block('f'))).toBe('paragraph');
    expect(blockKind(block('g', { text: '' }))).toBe('other');
  });

  it('blockMark 与 BLOCK_MARKS 一致', () => {
    expect(blockMark(block('a', { type: 'heading' }))).toBe('§');
    expect(blockMark(block('b'))).toBe('¶');
    expect(blockMark(block('c', { rows: [['x']] }))).toBe('▦');
    expect(blockMark(block('d', { formula: 'x' }))).toBe('ƒ');
    expect(blockMark(block('e', { image: 'x' }))).toBe('◫');
    expect(blockMark(block('f', { type: 'listItem' }))).toBe('·');
    expect(blockMark(block('g', { text: '' }))).toBe('…');
  });

  it('anchorKey 页面 > 幻灯片 > 表格单元格，无出处返回 null', () => {
    expect(anchorKey(block('a', { anchor: { ...anchor, page: 2 } }))).toBe('page:2');
    expect(anchorKey(block('b', { anchor: { ...anchor, slide: 3 } }))).toBe('slide:3');
    expect(anchorKey(block('c', { anchor: { ...anchor, sheet: 'Sheet1', cell: 'A1:B3' } }))).toBe('sheet:Sheet1:A1:B3');
    expect(anchorKey(block('d'))).toBeNull();
  });

  it('markContinuations 只对连续同出处编号，无出处的块不连笺', () => {
    const blocks = [
      block('a', { anchor: { ...anchor, page: 1 } }),
      block('b', { anchor: { ...anchor, page: 1 } }),
      block('c', { anchor: { ...anchor, page: 2 } }),
      block('d'),
      block('e'),
      block('f', { anchor: { ...anchor, sheet: 'Sheet1', cell: 'A1:B3' } }),
      block('g', { anchor: { ...anchor, sheet: 'Sheet1', cell: 'D1:E2' } }),
    ];
    expect(markContinuations(blocks)).toEqual([false, true, false, false, false, false, false]);
  });

  it('markContinuations 空数组返回空数组', () => {
    expect(markContinuations([])).toEqual([]);
  });

  it('clampQuote 截断到 8000 字', () => {
    expect(clampQuote('abc')).toBe('abc');
    const long = '字'.repeat(MAX_QUOTE_CHARS + 12);
    expect(clampQuote(long).length).toBe(MAX_QUOTE_CHARS);
  });

  it('readProgress 处理边界与非法 total', () => {
    expect(readProgress(3, 6)).toBe(0.5);
    expect(readProgress(9, 6)).toBe(1);
    expect(readProgress(-1, 6)).toBe(0);
    expect(readProgress(3, 0)).toBe(0);
    expect(readProgress(3, Number.NaN)).toBe(0);
  });

  it('pageCursor 计算页码游标并钳制范围', () => {
    expect(pageCursor(1, 4)).toEqual({ left: 0, width: 25 });
    expect(pageCursor(3, 4)).toEqual({ left: 50, width: 25 });
    expect(pageCursor(9, 4)).toEqual({ left: 75, width: 25 });
    expect(pageCursor(1, undefined)).toBeNull();
    expect(pageCursor(1, 0)).toBeNull();
  });
});
