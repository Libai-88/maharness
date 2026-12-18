import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import RailEmpty from './RailEmpty';

/**
 * 「目录脊」空态只在会话列表真的为空时出现（正常启动会自动建一条会话），
 * 因此用组件测试锁住三条空白目录线与原文案，不再依赖 E2E 造空库。
 */
describe('RailEmpty', () => {
  it('画三条长短不一的目录空白线，文案保持原样', () => {
    const { container } = render(<RailEmpty />);
    const rules = container.querySelectorAll('.ms-empty-rule');
    expect(rules).toHaveLength(3);
    expect(screen.getByText('还没有对话')).toBeTruthy();
    expect(screen.getByText('点击「新会话」开始。')).toBeTruthy();
  });
});
