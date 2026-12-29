import { useMemo } from 'react';
import { resolveAnchorMessageId } from '../../chat/model';
import type { VirtualRow } from '../../chat/virtual-rows';
import { useViewActions, ViewNotice } from './view-actions';
import type { ChatThreadProps } from './chat-thread-types';
import { useFreshTimeline } from './chat-thread-hooks';
import type { TimelineRenderProps } from './chat-timeline-rows';
import { useVirtualChatScroll } from './use-virtual-chat-scroll';
import VirtualRowsViewport from './VirtualRowsViewport';

export default function VirtualChatThread({
  rows,
  timeline,
  loadingEarlierMessages = false,
  onLoadEarlierMessages,
  onDraft,
  canResend,
  onResend,
  modelTag,
  squad,
  pattedId,
  onPat,
  onQuote,
  onRemove,
  streaming,
  focusMessageId,
  jumpRequest,
  outlineEntries = [],
  onOutlineActiveChange,
}: ChatThreadProps & { rows: VirtualRow[] }) {
  const { viewNotice, handleViewAction } = useViewActions(onDraft);
  const freshKeys = useFreshTimeline(timeline);
  const anchors = useMemo(() => outlineEntries.map((entry) => entry.anchorId), [outlineEntries]);
  const scroll = useVirtualChatScroll(rows, { outlineAnchors: anchors, onOutlineActiveChange });
  const focusAnchorId = resolveAnchorMessageId(timeline, focusMessageId);
  const landing = useMemo(
    () => ({
      targetId: jumpRequest?.anchorId ?? focusAnchorId ?? null,
      requestKey: jumpRequest ? `jump:${jumpRequest.nonce}` : focusAnchorId ? `focus:${focusAnchorId}` : null,
    }),
    [jumpRequest, focusAnchorId],
  );
  const render = useMemo<TimelineRenderProps>(
    () => ({ freshKeys, canResend, onResend, modelTag, squad, pattedId, onPat, onQuote, onRemove, onViewAction: handleViewAction }),
    [freshKeys, canResend, onResend, modelTag, squad, pattedId, onPat, onQuote, onRemove, handleViewAction],
  );
  return (
    <>
      <VirtualRowsViewport
        rows={rows}
        render={render}
        scroll={scroll}
        streaming={streaming}
        loadingEarlierMessages={loadingEarlierMessages}
        onLoadEarlierMessages={onLoadEarlierMessages}
        landing={landing}
        showEndButton={timeline.length > 0}
      />
      <ViewNotice text={viewNotice} />
    </>
  );
}
