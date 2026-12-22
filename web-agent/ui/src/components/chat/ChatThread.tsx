import { useEffect, useMemo, useRef, useState } from 'react';
import { m } from 'motion/react';
import { useFreshKeys } from '../../motion/useFreshKeys';
import { rise } from '../../motion/tokens';
import type { ChatMessage } from '../../types';
import { anchorMessageId, resolveAnchorMessageId, type ChatMarkerItem, type ChatTimelineItem, type ChatTurn } from '../../chat/model';
import type { OutlineEntry } from '../../chat/outline';
import type { ViewAction } from '../../generated/ui';
import { useViewActions, ViewNotice } from './view-actions';
import { UsersRound as IconParallel } from 'lucide-react';
import { materialApi, type MaterialCapabilities } from '../../material-api';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { AssistantRun, UserMessage } from './message';
import WelcomeHero from './WelcomeHero';
import MessageLander from './MessageLander';
import OutlineTracker from './OutlineTracker';
import ThreadEndButton from './ThreadEndButton';

interface Props {
  timeline: ChatTimelineItem[];
  hasModels: boolean;
  hasEarlierMessages?: boolean;
  loadingEarlierMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  onSend: (text: string) => void;
  onDraft?: (text: string) => void;
  canResend: boolean;
  onResend: (text: string, requestKey?: string, images?: string[]) => void;
  modelTag: string;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
  pattedId?: string | null;
  onPat: (id: string) => void;
  onQuote: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
  greet: string;
  streaming: boolean;
  onOpenSettings?: () => void;
  focusMessageId?: string | null;
  jumpRequest?: { anchorId: string; nonce: number } | null;
  outlineEntries?: OutlineEntry[];
  onOutlineActiveChange?: (anchorId: string | null) => void;
}

function useMaterialCapabilities() {
  const [capabilities, setCapabilities] = useState<MaterialCapabilities | null>(null);
  useEffect(() => {
    let alive = true;
    void materialApi
      .capabilities()
      .then((value) => {
        if (alive) setCapabilities(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return capabilities;
}

function noop() {}

function useFreshTimeline(timeline: ChatTimelineItem[]) {
  const keys = useMemo(
    () =>
      timeline.flatMap((item) => {
        if (item.kind === 'marker') return [`marker:${item.id}`];
        return [...(item.user ? [`user:${item.user.id}`] : []), ...item.runs.map((run) => `run:${run.id}`)];
      }),
    [timeline],
  );
  // 只给本次新增且追加在末尾的消息一次入场；历史首屏、前插更早消息、流式 token 更新都不动。
  return useFreshKeys(keys, true);
}

interface TurnProps {
  item: ChatTurn;
  freshKeys: ReadonlySet<string>;
  canResend: boolean;
  onResend: (text: string, requestKey?: string, images?: string[]) => void;
  modelTag: string;
  squad?: Props['squad'];
  pattedId?: Props['pattedId'];
  onPat: (id: string) => void;
  onQuote: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
  onViewAction: (action: ViewAction, values?: Record<string, unknown>) => void;
}

function renderTimelineTurn({
  item,
  freshKeys,
  canResend,
  onResend,
  modelTag,
  squad,
  pattedId,
  onPat,
  onQuote,
  onRemove,
  onViewAction,
}: TurnProps) {
  const userFresh = !!item.user && freshKeys.has(`user:${item.user.id}`);
  return [
    item.user && (
      <MessageScrollerItem key={`user:${item.user.id}`} messageId={item.user.id} scrollAnchor>
        <m.div
          className="min-w-0"
          data-motion="message-enter"
          data-motion-fresh={userFresh ? 'true' : 'false'}
          variants={rise}
          initial={userFresh ? 'hidden' : false}
          animate="visible"
        >
          <UserMessage message={item.user} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove} />
        </m.div>
      </MessageScrollerItem>
    ),
    ...item.runs.map((run) => {
      const anchorId = anchorMessageId(run.message);
      const fresh = freshKeys.has(`run:${run.id}`);
      return (
        <MessageScrollerItem key={run.id} messageId={anchorId}>
          <m.div
            className="min-w-0"
            data-motion="message-enter"
            data-motion-fresh={fresh ? 'true' : 'false'}
            variants={rise}
            initial={fresh ? 'hidden' : false}
            animate="visible"
          >
            <AssistantRun
              run={run}
              retryText={item.user?.content}
              canResend={canResend}
              onResend={onResend}
              modelTag={modelTag}
              squad={squad}
              patted={pattedId === run.message.id}
              onPat={() => onPat(run.message.id)}
              onQuote={onQuote}
              onRemove={onRemove}
              onViewAction={onViewAction}
            />
          </m.div>
        </MessageScrollerItem>
      );
    }),
  ];
}

function TimelineMarker({ item }: { item: ChatMarkerItem }) {
  return (
    <MessageScrollerItem messageId={item.id}>
      <Marker
        variant={item.marker === 'time' ? 'separator' : 'default'}
        className={cn('chat-marker', item.marker === 'time' && 'my-1')}
        data-testid={item.marker === 'system' ? 'system-message' : undefined}
        role={item.marker === 'join' ? 'status' : undefined}
      >
        {item.marker === 'join' && (
          <MarkerIcon>
            <IconParallel size={13} />
          </MarkerIcon>
        )}
        <MarkerContent>
          {item.marker === 'join' ? (
            <>
              <b>{item.member}</b> 加入了协作
            </>
          ) : (
            item.content
          )}
        </MarkerContent>
      </Marker>
    </MessageScrollerItem>
  );
}

export default function ChatThread({
  timeline,
  hasModels,
  hasEarlierMessages = false,
  loadingEarlierMessages = false,
  onLoadEarlierMessages,
  onSend,
  onDraft,
  canResend,
  onResend,
  modelTag,
  squad,
  pattedId,
  onPat,
  onQuote,
  onRemove,
  greet,
  streaming,
  onOpenSettings,
  focusMessageId,
  jumpRequest,
  outlineEntries = [],
  onOutlineActiveChange,
}: Props) {
  const capabilities = useMaterialCapabilities();
  const { viewNotice, handleViewAction } = useViewActions(onDraft);
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusAnchorId = resolveAnchorMessageId(timeline, focusMessageId);
  const landingTarget = jumpRequest?.anchorId ?? focusAnchorId ?? null;
  const landingKey = jumpRequest ? `jump:${jumpRequest.nonce}` : focusAnchorId ? `focus:${focusAnchorId}` : null;
  const freshKeys = useFreshTimeline(timeline);
  return (
    <MessageScrollerProvider defaultScrollPosition="end">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport ref={viewportRef} aria-label="对话消息" preserveScrollOnPrepend>
          <MessageScrollerContent
            aria-busy={streaming}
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
                  greet={greet}
                  hasModels={hasModels}
                  capabilities={capabilities}
                  onPick={onDraft ?? onSend}
                  onOpenSettings={onOpenSettings}
                />
              </MessageScrollerItem>
            )}
            {timeline.flatMap((item) =>
              item.kind === 'marker'
                ? [<TimelineMarker key={item.id} item={item} />]
                : renderTimelineTurn({
                    item,
                    freshKeys,
                    canResend,
                    onResend,
                    modelTag,
                    squad,
                    pattedId,
                    onPat,
                    onQuote,
                    onRemove,
                    onViewAction: handleViewAction,
                  }),
            )}
          </MessageScrollerContent>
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
