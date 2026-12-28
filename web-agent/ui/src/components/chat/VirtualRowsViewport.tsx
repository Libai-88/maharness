import type { VirtualRow } from '../../chat/virtual-rows';
import type { TimelineRenderProps } from './chat-timeline-rows';
import type { VirtualChatScroll } from './use-virtual-chat-scroll';
import VirtualChatLander from './VirtualChatLander';
import VirtualEndButton from './VirtualEndButton';
import VirtualRowView from './VirtualRowView';

interface Props {
  rows: VirtualRow[];
  render: TimelineRenderProps;
  scroll: VirtualChatScroll;
  streaming: boolean;
  loadingEarlierMessages: boolean;
  onLoadEarlierMessages?: () => void;
  landing: { targetId: string | null; requestKey: string | number | null };
  showEndButton: boolean;
}

export default function VirtualRowsViewport(props: Props) {
  const { rows, render, scroll, landing } = props;
  const visible = rows.slice(scroll.range.start, Math.max(scroll.range.start, scroll.range.end + 1));
  const header = rows[0]?.kind === 'header' && scroll.range.start > 0 ? rows[0] : null;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="message-scroller" data-virtualized="true">
      <section
        ref={scroll.viewportRef}
        onScroll={scroll.onScroll}
        aria-label="对话消息"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动对话区域需可键盘聚焦，承载 PageUp/PageDown 与方向键滚动
        tabIndex={0}
        data-slot="message-scroller-viewport"
        className="size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content"
      >
        <div
          data-slot="message-scroller-content"
          aria-busy={props.streaming}
          className="chat-thread-content mx-auto w-full max-w-3xl min-w-0 px-4 pt-5 pb-40 sm:px-8 sm:pt-7 sm:pb-44"
        >
          <div data-testid="virtual-chat-spacer" style={{ position: 'relative', height: scroll.layout.total }}>
            {header && (
              <VirtualRowView
                key={header.key}
                row={header}
                top={0}
                render={render}
                registerRow={scroll.registerRow}
                loadingEarlierMessages={props.loadingEarlierMessages}
                onLoadEarlierMessages={props.onLoadEarlierMessages}
              />
            )}
            {visible.map((row, offset) => (
              <VirtualRowView
                key={row.key}
                row={row}
                top={scroll.layout.prefix[scroll.range.start + offset] ?? 0}
                render={render}
                registerRow={scroll.registerRow}
                loadingEarlierMessages={props.loadingEarlierMessages}
                onLoadEarlierMessages={props.onLoadEarlierMessages}
              />
            ))}
          </div>
        </div>
      </section>
      <VirtualChatLander
        targetId={landing.targetId}
        requestKey={landing.requestKey}
        scrollToMessage={scroll.scrollToMessage}
        viewportRef={scroll.viewportRef}
      />
      {props.showEndButton && <VirtualEndButton streaming={props.streaming} active={!scroll.atBottom} onScrollToEnd={scroll.scrollToEnd} />}
    </div>
  );
}
