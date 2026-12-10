import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { View } from '../View';
import { BROKEN_FIXTURES, VALID_FIXTURES } from '../fixtures';

const valid = Object.fromEntries(VALID_FIXTURES.map((fixture) => [fixture.id, fixture]));

describe('View renderer', () => {
  it('8 个正常 fixture 都能渲染，不进入 fallback', () => {
    for (const fixture of VALID_FIXTURES) {
      const { container, unmount } = render(<View payload={fixture.payload} />);
      expect(container.querySelector('[data-genui="fallback"]'), fixture.id).toBeNull();
      expect(container.querySelector('[data-genui="view"]'), fixture.id).not.toBeNull();
      unmount();
    }
  });

  it('dashboard 的 $state 数值与列表能落到 DOM', () => {
    render(<View payload={valid.dashboard.payload} />);
    expect(screen.getByText('今日工作台')).toBeTruthy();
    expect(screen.getByText('待办')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();
    expect(screen.getByText('拆分 agent 工具调用阶段')).toBeTruthy();
  });

  it('compare 的按钮把动作交回宿主', () => {
    const onAction = vi.fn();
    render(<View payload={valid.compare.payload} onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: '按 B 展开' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toMatchObject({ id: 'pick-b', kind: 'prompt' });
  });

  it('form 提交时带回字段值', () => {
    const onAction = vi.fn();
    render(<View payload={valid.form.payload} onAction={onAction} />);
    fireEvent.change(screen.getByLabelText('补充约束'), { target: { value: '不要紫色' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][1]).toMatchObject({ note: '不要紫色', budget: 80 });
  });

  it('compare 的表格支持本地筛选、排序与勾选', () => {
    render(<View payload={valid.compare.payload} />);
    fireEvent.change(screen.getByLabelText('筛选表格'), { target: { value: 'C' } });
    expect(screen.getByText('C')).toBeTruthy();
    expect(screen.queryByText('A')).toBeNull();
    fireEvent.change(screen.getByLabelText('筛选表格'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('选择第 1 行'));
    expect(screen.getByText('已选 1 行')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /方案/ }));
    expect(screen.getByText('A')).toBeTruthy();
  });

  it('Table 的 widths 生成固定列宽', () => {
    const payload = {
      ...valid.compare.payload,
      spec: {
        root: 'root',
        elements: {
          root: {
            type: 'Table',
            props: { columns: ['名称', '值'], rows: [['A', '1']], widths: [8, 4] },
          },
        },
      },
    };
    const { container } = render(<View payload={payload} />);
    const columns = container.querySelectorAll('col');
    expect(columns).toHaveLength(2);
    expect((columns[0] as HTMLElement).style.width).toBe('8rem');
    expect((columns[1] as HTMLElement).style.width).toBe('4rem');
    fireEvent.keyDown(screen.getByRole('separator', { name: '调整「名称」列宽' }), { key: 'ArrowRight' });
    expect((container.querySelectorAll('col')[0] as HTMLElement).style.width).toBe('9rem');
  });

  it('plan 的清单可筛选、可勾选', () => {
    render(<View payload={valid.plan.payload} />);
    fireEvent.change(screen.getByLabelText('筛选条目'), { target: { value: 'fixture' } });
    expect(screen.getByText('补 chart/plan fixture')).toBeTruthy();
    expect(screen.queryByText('实现表格排序与筛选')).toBeNull();
    const checkbox = screen.getByLabelText('补 chart/plan fixture') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(screen.getByRole('button', { name: '导出计划' })).toBeTruthy();
  });

  it('文件树文件夹可展开/收起', () => {
    render(<View payload={valid.review.payload} />);
    expect(screen.getAllByText('ui.ts')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '收起 contracts' }));
    expect(screen.getAllByText('ui.ts')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '展开 contracts' }));
    expect(screen.getAllByText('ui.ts')).toHaveLength(2);
  });

  it('6 个损坏 fixture 全部降级，且保留可读提示', () => {
    for (const fixture of BROKEN_FIXTURES) {
      const { container, unmount } = render(<View payload={fixture.payload} />);
      expect(container.querySelector('[data-genui="fallback"]'), fixture.id).not.toBeNull();
      expect(screen.getByText(/视图暂不可用|视图渲染失败/), fixture.id).toBeTruthy();
      unmount();
    }
  });
});
