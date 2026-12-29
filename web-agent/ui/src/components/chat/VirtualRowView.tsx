import { memo } from 'react';
import type { VirtualRow } from '../../chat/virtual-rows';
import { Button } from '@/components/ui/button';
import { renderVirtualRow, type TimelineRenderProps } from './chat-timeline-rows';

interface Props {
  row: VirtualRow;
  top: number;
  render: TimelineRenderProps;
  registerRow: (key: string) => (element: HTMLDivElement | null) => void;
  loadingEarlierMessages: boolean;
  onLoadEarlierMessages?: () => void;
}

function VirtualRowView({ row, top, render, registerRow, loadingEarlierMessages, onLoadEarlierMessages }: Props) {
  return (
    <div
      ref={registerRow(row.key)}
      data-virtual-key={row.key}
      data-virtual-row={row.kind}
      data-slot="message-scroller-item"
      data-message-id={row.messageId}
      data-scroll-anchor={row.scrollAnchor ? 'true' : 'false'}
      className="min-w-0 pb-[22px]"
      style={{ position: 'absolute', top, left: 0, right: 0 }}
    >
      {row.kind === 'header' ? (
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" disabled={loadingEarlierMessages} onClick={onLoadEarlierMessages}>
            {loadingEarlierMessages ? '加载中…' : '加载更早消息'}
          </Button>
        </div>
      ) : (
        renderVirtualRow(row, render)
      )}
    </div>
  );
}

export default memo(VirtualRowView);
