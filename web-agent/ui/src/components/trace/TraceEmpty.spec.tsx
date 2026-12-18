import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import TraceEmpty from './TraceEmpty';

/** pruned 空态在 E2E 里要造一条带 prunedAt 的历史运行太重，这里用组件测试锁住两套原文案 */
describe('TraceEmpty', () => {
  it('默认空态：走纸带上画空心节点，文案保持原样', () => {
    const { container } = render(<TraceEmpty pruned={false} />);
    expect(container.querySelector('.rt-empty-mark')).toBeTruthy();
    expect(screen.getByText('暂无运行记录')).toBeTruthy();
    expect(screen.getByText('发送消息后，每一步动作都会实时出现在这里。')).toBeTruthy();
  });

  it('明细已清理空态：保留保留窗口说明', () => {
    render(<TraceEmpty pruned />);
    expect(screen.getByText('运行明细已清理')).toBeTruthy();
    expect(screen.getByText('该运行超过保留窗口，步骤明细已清理；运行审计字段仍保留。')).toBeTruthy();
  });
});
