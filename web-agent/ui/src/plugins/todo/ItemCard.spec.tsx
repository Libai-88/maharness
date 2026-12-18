import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ItemCard from './ItemCard';
import type { Attempt, Row } from './types';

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
    const { container } = render(<ItemCard {...baseProps} item={item({ lifecycle: 'review' })} />);
    expect(screen.getByText('确认完成')).toBeTruthy();
    expect(screen.getByText('重新打开')).toBeTruthy();
    expect(screen.queryByText('现在执行')).toBeNull();
    const article = container.querySelector('article.todo-entry');
    expect(article?.getAttribute('data-lifecycle')).toBe('review');
    expect(article?.querySelector('.todo-tag--review')?.textContent).toBe('结果待确认');
    expect(article?.querySelector('.todo-tag--prio')?.textContent).toBe('优先级 中');
  });

  it('点击编辑回调对应的处理函数', () => {
    const onEdit = vi.fn();
    render(<ItemCard {...baseProps} item={item()} onEdit={onEdit} />);
    screen.getByText('编辑').click();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('日期票根显示原始日期、时间与时区，未排期用虚线标签', () => {
    const { container, rerender } = render(<ItemCard {...baseProps} item={item({ due: '2026-12-10', dueTime: '10:30' })} />);
    expect(container.querySelector('.todo-due-date')?.textContent).toBe('2026-12-10');
    expect(container.querySelector('.todo-due-time')?.textContent).toContain('10:30');
    expect(container.querySelector('.todo-due-time')?.textContent).toContain('Asia/Shanghai');
    expect(container.querySelector('.todo-due')?.getAttribute('data-tone')).toBe('overdue');
    expect(container.querySelector('.todo-due-flag')?.textContent).toBe('逾期');

    rerender(<ItemCard {...baseProps} item={item({ due: '', dueTime: '' })} />);
    expect(container.querySelector('.todo-due-date')?.textContent).toBe('未排期');
    expect(container.querySelector('.todo-due-date--empty')).toBeTruthy();
    expect(container.querySelector('.todo-due-flag')).toBeNull();
    expect(container.querySelector('.todo-due')?.getAttribute('data-tone')).toBe('none');
  });

  it('优先级文案不依赖颜色，元信息只在有真实值时渲染', () => {
    const { container, rerender } = render(
      <ItemCard
        {...baseProps}
        item={item({
          prio: 1,
          pid: 'p1',
          repeat: 'weekly',
          materials: [
            { id: 'm1', version: '1' },
            { id: 'm2', version: '2' },
          ],
        })}
        projects={[{ id: 'p1', name: '毕业论文' }]}
      />,
    );
    const article = container.querySelector('article.todo-entry');
    expect(article?.getAttribute('data-priority')).toBe('1');
    expect(article?.querySelector('.todo-tag--prio')?.textContent).toBe('优先级 紧急');
    const meta = container.querySelector('.todo-entry-meta');
    expect(meta?.textContent).toContain('项目 · 毕业论文');
    expect(meta?.textContent).toContain('重复 · 每周');
    expect(meta?.textContent).toContain('资料 2');

    rerender(<ItemCard {...baseProps} item={item({ prio: 2, pid: 'missing' })} />);
    expect(container.querySelector('.todo-tag--prio')?.textContent).toBe('优先级 高');
    expect(container.querySelector('.todo-entry-meta')?.textContent).toContain('项目 · missing');
    rerender(<ItemCard {...baseProps} item={item()} />);
    expect(container.querySelector('.todo-entry-meta')).toBeNull();
  });

  it('执行中事项显示呼吸点、运行文案与查看执行按钮', () => {
    const attempts: Attempt[] = [
      {
        runId: 'run-1',
        itemRevision: 1,
        run: { id: 'run-1', status: 'running', updatedAt: 1 } as NonNullable<Attempt['run']>,
      },
    ];
    const { container } = render(<ItemCard {...baseProps} item={item({ attempts })} activeRun={attempts[0].run} />);
    const article = container.querySelector('article.todo-entry');
    expect(article?.getAttribute('data-running')).toBe('true');
    const runTag = container.querySelector('.todo-run-tag');
    expect(runTag?.textContent).toContain('执行中');
    expect(runTag?.querySelector('.todo-run-dot')).toBeTruthy();
    expect(screen.getByText('查看执行')).toBeTruthy();
    expect(article?.querySelector('.todo-last-run')).toBeNull();
  });

  it('已完成事项保留重新打开与归档按钮', () => {
    const { container } = render(<ItemCard {...baseProps} item={item({ lifecycle: 'done' })} />);
    const article = container.querySelector('article.todo-entry');
    expect(article?.getAttribute('data-lifecycle')).toBe('done');
    expect(container.querySelector('.todo-entry-title')?.classList.contains('todo-entry-title')).toBe(true);
    expect(screen.getByText('重新打开')).toBeTruthy();
    expect(screen.getByText('归档')).toBeTruthy();
    expect(screen.queryByText('现在执行')).toBeNull();
    expect(screen.queryByText('标记完成')).toBeNull();
  });
});
