import { memo, useMemo, useRef } from 'react';
import { useViewActions, ViewNotice } from './view-actions';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { Button } from '@/components/ui/button';
import type { ChatTimelineItem } from '../../chat/model';
import { anchorMessageId, resolveAnchorMessageId } from '../../chat/model';
import type { ChatMarkerItem, ChatTurn } from '../../chat/model';
import MessageLander from './MessageLander';
import OutlineTracker from './OutlineTracker';
import ThreadEndButton from './ThreadEndButton';
import WelcomeHero from './WelcomeHero';
import type { ChatThreadProps } from './chat-thread-types';
import { noop, useFreshTimeline, useMaterialCapabilities } from './chat-thread-hooks';

function EmptyWelcomeThread(props: {
  streaming: boolean;
  greet: string;
  hasModels: boolean;
  capabilities: ReturnType<typeof useMaterialCapabilities>;
  onPick: (text: string) => void;
  onOpenSettings?: () => void;
}) {
  const viewportClass =
    'size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content';
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="message-scroller">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 与 MessageScroller 视口一致，支持键盘滚动 */}
      <section aria-label="对话消息" tabIndex={0} data-slot="message-scroller-viewport" className={viewportClass}>
        <div
          role="log"
          aria-relevant="additions"
          aria-busy={props.streaming}
          data-slot="message-scroller-content"
          className="chat-thread-content mx-auto flex h-max min-h-full w-full max-w-3xl min-w-0 flex-col gap-6 px-4 pt-5 pb-40 sm:gap-[22px] sm:px-8 sm:pt-7 sm:pb-44"
        >
          <div data-slot="message-scroller-item" className="min-w-0 shrink-0 [contain-intrinsic-size:auto_10rem] [content-visibility:auto]">
            <WelcomeHero
              greet={props.greet}
              hasModels={props.hasModels}
              capabilities={props.capabilities}
              onPick={props.onPick}
              onOpenSettings={props.onOpenSettings}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
import { markerRowContent, runRowContent, userRowContent, type TimelineRenderProps } from './chat-timeline-rows';

const StaticMarker = memo(function StaticMarker({ item }: { item: ChatMarkerItem }) {
  return <MessageScrollerItem messageId={item.id}>{markerRowContent(item)}</MessageScrollerItem>;
});

function staticTurnItems(item: ChatTurn, render: TimelineRenderProps) {
  const user = userRowContent(item, render);
  return [
    user && item.user ? (
      <MessageScrollerItem key={`user:${item.user.id}`} messageId={item.user.id} scrollAnchor>
        {user}
      </MessageScrollerItem>
    ) : null,
    ...item.runs.map((run) => (
      <MessageScrollerItem key={run.id} messageId={anchorMessageId(run.message)}>
        {runRowContent(item, run, render)}
      </MessageScrollerItem>
    )),
  ];
}

interface ItemsProps {
  timeline: ChatTimelineItem[];
  hasModels: boolean;
  hasEarlierMessages: boolean;
  loadingEarlierMessages: boolean;
  onLoadEarlierMessages?: () => void;
  onSend: (text: string) => void;
  onDraft?: (text: string) => void;
  greet: string;
  streaming: boolean;
  onOpenSettings?: () => void;
  render: TimelineRenderProps;
  capabilities: ReturnType<typeof useMaterialCapabilities>;
}

const StaticTimelineItems = memo(function StaticTimelineItems(props: ItemsProps) {
  const { timeline, hasEarlierMessages, loadingEarlierMessages, onLoadEarlierMessages, render } = props;
  return (
    <MessageScrollerContent
      aria-busy={props.streaming}
      className="chat-thread-content mx-auto w-full max-w-3xl min-w-0 gap-6 px-4 pt-5 pb-40 sm:gap-[22px] sm:px-8 sm:pt-7 sm:pb-44"
    >
      {hasEarlierMessages && (
        <MessageScrollerItem messageId="load-earlier">
          <div className="flex justify-center">
            <Button variant="ghost" size="sm" disabled={loadingEarlierMessages} onClick={onLoadEarlierMessages}>
              {loadingEarlierMessages ? '加载中…' : '加载更早消息'}
            </Button>
          </div>
        </MessageScrollerItem>
      )}
      {timeline.length === 0 && (
        <MessageScrollerItem messageId="hero">
          <WelcomeHero
            greet={props.greet}
            hasModels={props.hasModels}
            capabilities={props.capabilities}
            onPick={props.onDraft ?? props.onSend}
            onOpenSettings={props.onOpenSettings}
          />
        </MessageScrollerItem>
      )}
      {timeline.flatMap((item) => (item.kind === 'marker' ? [<StaticMarker key={item.id} item={item} />] : staticTurnItems(item, render)))}
    </MessageScrollerContent>
  );
});

export default function StaticChatThread(props: ChatThreadProps) {
  const { timeline, onDraft, canResend, onResend, modelTag, squad, pattedId, onPat, onQuote, onRemove, streaming } = props;
  const { focusMessageId, jumpRequest, outlineEntries = [], onOutlineActiveChange } = props;
  const capabilities = useMaterialCapabilities();
  const { viewNotice, handleViewAction } = useViewActions(onDraft);
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusAnchorId = resolveAnchorMessageId(timeline, focusMessageId);
  const landingTarget = jumpRequest?.anchorId ?? focusAnchorId ?? null;
  const landingKey = jumpRequest ? `jump:${jumpRequest.nonce}` : focusAnchorId ? `focus:${focusAnchorId}` : null;
  const freshKeys = useFreshTimeline(timeline);
  const render = useMemo<TimelineRenderProps>(
    () => ({ freshKeys, canResend, onResend, modelTag, squad, pattedId, onPat, onQuote, onRemove, onViewAction: handleViewAction }),
    [freshKeys, canResend, onResend, modelTag, squad, pattedId, onPat, onQuote, onRemove, handleViewAction],
  );
  if (timeline.length === 0 && props.hasEarlierMessages !== true) {
    return (
      <>
        <EmptyWelcomeThread
          streaming={streaming}
          greet={props.greet}
          hasModels={props.hasModels}
          capabilities={capabilities}
          onPick={onDraft ?? props.onSend}
          onOpenSettings={props.onOpenSettings}
        />
        <ViewNotice text={viewNotice} />
      </>
    );
  }
  return (
    <MessageScrollerProvider defaultScrollPosition="end">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport ref={viewportRef} aria-label="对话消息" preserveScrollOnPrepend>
          <StaticTimelineItems
            timeline={timeline}
            hasModels={props.hasModels}
            hasEarlierMessages={props.hasEarlierMessages === true}
            loadingEarlierMessages={props.loadingEarlierMessages === true}
            onLoadEarlierMessages={props.onLoadEarlierMessages}
            onSend={props.onSend}
            onDraft={onDraft}
            greet={props.greet}
            streaming={streaming}
            onOpenSettings={props.onOpenSettings}
            render={render}
            capabilities={capabilities}
          />
        </MessageScrollerViewport>
        <OutlineTracker
          viewportRef={viewportRef}
          anchors={outlineEntries.map((entry) => entry.anchorId)}
          onChange={onOutlineActiveChange ?? noop}
        />
        <MessageLander targetId={landingTarget} requestKey={landingKey} viewportRef={viewportRef} />
        {timeline.length > 0 && <ThreadEndButton streaming={streaming} />}
      </MessageScroller>
      <ViewNotice text={viewNotice} />
    </MessageScrollerProvider>
  );
}
