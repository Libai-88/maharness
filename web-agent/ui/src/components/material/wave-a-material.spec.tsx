import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { DocumentBlock } from '../../material-api';
import { BlockExtras, OrphanComments } from './BlockExtras';
import {
  applyRangeAsOrder,
  buildReorderSpec,
  initPageItems,
  movePageItem,
  parsePageRangeText,
  rotateItems,
  toggleRemoved,
} from './pdf-pages-plan';

describe('pdf-pages-plan 纯状态规划', () => {
  test('重排、删除标记与旋转映射到结果页序号', () => {
    let items = initPageItems(4);
    items = movePageItem(items, 0, 2);
    expect(items.map((i) => i.sourcePage)).toEqual([2, 3, 1, 4]);

    const removedUids = new Set([items[1].uid]);
    items = toggleRemoved(items, removedUids, true);
    const keptUid = items[2].uid;
    items = rotateItems(items, new Set([keptUid]), 90);

    const spec = buildReorderSpec(items, { watermarkText: ' DRAFT ', pageNumbers: true });
    expect(spec.operation).toBe('reorder');
    expect(spec.order).toEqual([2, 1, 4]);
    expect(spec.rotations).toEqual([{ page: 2, degrees: 90 }]);
    expect(spec.watermarkText).toBe('DRAFT');
    expect(spec.pageNumbers).toBe(true);
  });

  test('全删拒绝提交、页码范围解析严格校验边界', () => {
    const allRemoved = toggleRemoved(initPageItems(2), new Set(['p1', 'p2']), true);
    expect(() => buildReorderSpec(allRemoved)).toThrow(/至少/);
    expect(parsePageRangeText('1,3-4', 5)).toEqual([1, 3, 4]);
    expect(() => parsePageRangeText('6', 5)).toThrow(/超出/);
    expect(() => parsePageRangeText('4-2', 5)).toThrow(/超出/);
    expect(applyRangeAsOrder('3,1', 4).map((i) => i.sourcePage)).toEqual([3, 1]);
  });
});

describe('文档批注与链接展示组件', () => {
  test('批注父子线程、脚注尾注、演讲者备注与安全外链正确渲染', () => {
    const block: DocumentBlock = {
      id: 'b1',
      type: 'paragraph',
      text: '正文',
      anchor: { version: 'v1', blockId: 'b1' },
      speakerNotes: true,
      links: [
        { text: '参考', href: 'https://example.com' },
        { text: '坏链接', href: 'javascript:alert(1)' },
      ],
      notes: [
        { kind: 'footnote', id: '2', text: '脚注内容甲' },
        { kind: 'endnote', id: '5', text: '尾注内容乙' },
      ],
      comments: [
        { id: '10', author: '王老师', text: '父批注', blockId: 'b1' },
        { id: '11', author: '李同学', text: '子回复', parentId: '10', blockId: 'b1' },
      ],
    };
    render(<BlockExtras block={block} />);
    expect(screen.getByText('演讲者备注 · 只读')).toBeTruthy();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('脚注内容甲')).toBeTruthy();
    expect(screen.getByText('尾注内容乙')).toBeTruthy();
    expect(screen.getByText('批注（2）')).toBeTruthy();
    expect(screen.getByText('回复 #10')).toBeTruthy();
  });

  test('无附加信息时不渲染空容器；孤儿批注独立成区', () => {
    const { container } = render(
      <BlockExtras block={{ id: 'x', type: 'paragraph', text: '纯文本', anchor: { version: 'v1', blockId: 'x' } }} />,
    );
    expect(container.firstChild).toBeNull();
    render(<OrphanComments comments={[{ id: '99', text: '游离批注' }]} />);
    expect(screen.getByText('未定位到正文的批注（1）')).toBeTruthy();
    expect(screen.getByText('游离批注')).toBeTruthy();
  });
});
