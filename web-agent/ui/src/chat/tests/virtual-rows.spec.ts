import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../types';
import type { ChatMarkerItem, ChatRun, ChatTimelineItem } from '../model';
import {
  VIRTUAL_ROW_THRESHOLD,
  buildRowLayout,
  buildVirtualRows,
  estimateRowHeight,
  indexAtOffset,
  visibleRowRange,
} from '../virtual-rows';

function message(partial: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'content'>): ChatMessage {
  return partial;
}

function run(id: string, messageId: string): ChatRun {
  return {
    id,
    message: message({ id: messageId, role: 'assistant', content: `答复 ${id}` }),
    parts: [],
    streaming: false,
    cached: false,
  };
}

function turn(id: string, runIds: string[], withImages = false): ChatTimelineItem {
  return {
    kind: 'turn',
    id: `turn:${id}`,
    user: message({
      id,
      role: 'user',
      content: `提问 ${id}`,
      images: withImages ? ['data:image/png;base64,AAAA'] : undefined,
    }),
    runs: runIds.map((runId) => run(runId, `assistant-${runId}`)),
  };
}

describe('virtual-rows 行模型', () => {
  it('拍平时间线标记、用户行与多条助手运行并保留锚点', () => {
    const marker: ChatMarkerItem = { kind: 'marker', id: 'time:1', marker: 'time', content: '刚刚', ts: 1 };
    const rows = buildVirtualRows([marker, turn('u1', ['r1', 'r2']), turn('u2', ['r3'])], true);
    expect(rows.map((row) => row.key)).toEqual(['load-earlier', 'marker:time:1', 'user:u1', 'run:r1', 'run:r2', 'user:u2', 'run:r3']);
    expect(rows.map((row) => row.kind)).toEqual(['header', 'marker', 'user', 'run', 'run', 'user', 'run']);
    expect(rows.map((row) => row.messageId)).toEqual([
      'load-earlier',
      'time:1',
      'u1',
      'assistant-r1',
      'assistant-r2',
      'u2',
      'assistant-r3',
    ]);
    expect(rows.filter((row) => row.scrollAnchor).map((row) => row.key)).toEqual(['user:u1', 'user:u2']);
  });

  it('没有更早消息时不生成表头行', () => {
    expect(buildVirtualRows([], false)).toEqual([]);
    expect(buildVirtualRows([turn('u1', ['r1'])], false).map((row) => row.key)).toEqual(['user:u1', 'run:r1']);
  });

  it('按行类型估算高度且图片用户行更高', () => {
    const rows = buildVirtualRows([turn('u1', ['r1']), turn('u2', ['r2'], true)], true);
    expect(rows.map(estimateRowHeight)).toEqual([56, 86, 200, 220, 200]);
  });

  it('布局优先使用实测高度并按顺序累积', () => {
    const rows = buildVirtualRows([turn('u1', ['r1']), turn('u2', ['r2'])], false);
    const layout = buildRowLayout(rows, new Map([['user:u1', 120]]));
    expect(layout.heights).toEqual([120, 200, 86, 200]);
    expect(layout.prefix).toEqual([0, 120, 320, 406]);
    expect(layout.total).toBe(606);
  });

  it('二分定位覆盖首行、边界、间隔与末尾越界', () => {
    const layout = { prefix: [0, 100, 200, 300], heights: [100, 100, 100, 100], total: 400 };
    expect(indexAtOffset(layout, -50)).toBe(0);
    expect(indexAtOffset(layout, 0)).toBe(0);
    expect(indexAtOffset(layout, 99)).toBe(0);
    expect(indexAtOffset(layout, 100)).toBe(1);
    expect(indexAtOffset(layout, 250)).toBe(2);
    expect(indexAtOffset(layout, 350)).toBe(3);
    expect(indexAtOffset(layout, 9999)).toBe(3);
  });

  it('可见窗口带 overscan 并裁剪到边界，空布局返回空区间', () => {
    const layout = { prefix: [0, 100, 200, 300, 400, 500], heights: [100, 100, 100, 100, 100, 100], total: 600 };
    expect(visibleRowRange(layout, 0, 100, 0)).toEqual({ start: 0, end: 1 });
    expect(visibleRowRange(layout, 200, 100, 1)).toEqual({ start: 1, end: 4 });
    expect(visibleRowRange(layout, 500, 100, 2)).toEqual({ start: 3, end: 5 });
    expect(visibleRowRange({ prefix: [], heights: [], total: 0 }, 0, 600, 2)).toEqual({ start: 0, end: -1 });
  });

  it('虚拟化阈值贴合长会话设计（超过 80 行才启用）', () => {
    expect(VIRTUAL_ROW_THRESHOLD).toBe(80);
    const shortRows = buildVirtualRows(
      Array.from({ length: 40 }, (_, index) => turn(`u${index}`, [`r${index}`])),
      false,
    );
    const longRows = buildVirtualRows(
      Array.from({ length: 41 }, (_, index) => turn(`u${index}`, [`r${index}`])),
      false,
    );
    expect(shortRows.length).toBeLessThanOrEqual(VIRTUAL_ROW_THRESHOLD);
    expect(longRows.length).toBeGreaterThan(VIRTUAL_ROW_THRESHOLD);
  });
});
