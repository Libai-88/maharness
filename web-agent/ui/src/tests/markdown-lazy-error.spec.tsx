import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownLazy from '../components/MarkdownLazy';

vi.mock('../components/Markdown', () => ({
  default: () => {
    throw new Error('simulated streamdown chunk failure');
  },
}));

describe('Markdown 懒加载异常隔离', () => {
  afterEach(() => vi.restoreAllMocks());

  it('富文本渲染或 chunk 加载抛错时只降级本条为纯文本，父组件与相邻消息不崩', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <div data-testid="timeline-host">
        <div>相邻消息</div>
        <MarkdownLazy text="**重要结论** 纯文本降级仍可读" />
      </div>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('markdown-fallback').textContent).toContain('纯文本降级仍可读');
    });
    expect(screen.getByTestId('timeline-host')).toBeTruthy();
    expect(screen.getByText('相邻消息')).toBeTruthy();
  });
});
