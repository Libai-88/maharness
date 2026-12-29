// ui/src/components/MarkdownLazy.tsx —— Markdown 富文本懒加载（首帧纯文本立即可读，随后异步升级 Streamdown；失败只降级本条不拖垮会话）
import { Component, lazy, memo, Suspense, type ReactNode } from 'react';

const Markdown = lazy(() => import('./Markdown'));

if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
  window.requestIdleCallback(() => void import('./Markdown').catch(() => undefined), { timeout: 2500 });
}

function PlainTextFallback({ text }: { text: string }) {
  return (
    <div data-testid="markdown-fallback" className="whitespace-pre-wrap text-[15px] leading-[1.75]">
      {text}
    </div>
  );
}

class MarkdownErrorBoundary extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <PlainTextFallback text={this.props.text} />;
    return this.props.children;
  }
}

export default memo(function MarkdownLazy({ text }: { text: string }) {
  return (
    <MarkdownErrorBoundary text={text}>
      <Suspense fallback={<PlainTextFallback text={text} />}>
        <Markdown text={text} />
      </Suspense>
    </MarkdownErrorBoundary>
  );
});
