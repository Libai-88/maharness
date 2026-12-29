import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MarkdownLazy from '../components/MarkdownLazy';

vi.mock('../components/Markdown', () => ({
  default: ({ text }: { text: string }) => (
    <div data-testid="rich-markdown" data-text={text}>
      富文本：{text}
    </div>
  ),
}));

describe('Markdown 懒加载边界', () => {
  it('首帧同步渲染纯文本兜底（不闪空、立即可读），随后异步升级富文本', async () => {
    render(<MarkdownLazy text="**粗体** 首屏立即可读" />);
    const fallback = screen.getByTestId('markdown-fallback');
    expect(fallback.textContent).toBe('**粗体** 首屏立即可读');
    expect(screen.queryByTestId('rich-markdown')).toBeNull();
    await screen.findByTestId('rich-markdown');
  });
});
