import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ItemCard from './ItemCard';
import type { Row } from './types';

const item = (over: Partial<Row> = {}) =>
  ({
    id: 'item-1',
    title: '写周报',
    note: '',
    due: '2026-12-15',
    dueTime: '',
    timeZone: 'Asia/Shanghai',
    prio: 3,
    pid: '',
    repeat: '',
    status: 'todo',
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    lifecycle: 'todo',
    materials: [],
    attempts: [],
    ...over,
  }) as Row;

const baseProps = {
  projects: [],
  busy: false,
  onOpen: vi.fn(),
  onEdit: vi.fn(),
  onExecute: vi.fn(),
  onPatch: vi.fn(),
};

describe('ItemCard', () => {
  it('待办事项显示执行与完成动作，不显示待确认动作', () => {
    render(<ItemCard {...baseProps} item={item()} />);
    expect(screen.getByText('写周报')).toBeTruthy();
    expect(screen.getByText('现在执行')).toBeTruthy();
    expect(screen.getByText('标记完成')).toBeTruthy();
    expect(screen.queryByText('确认完成')).toBeNull();
  });

  it('待确认事项显示确认完成与重新打开', () => {
    render(<ItemCard {...baseProps} item={item({ lifecycle: 'review' })} />);
    expect(screen.getByText('确认完成')).toBeTruthy();
    expect(screen.getByText('重新打开')).toBeTruthy();
    expect(screen.queryByText('现在执行')).toBeNull();
  });

  it('点击编辑回调对应的处理函数', () => {
    const onEdit = vi.fn();
    render(<ItemCard {...baseProps} item={item()} onEdit={onEdit} />);
    screen.getByText('编辑').click();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
