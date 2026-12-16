import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../types';
import { anchorMessageId, resolveAnchorMessageId, type ChatMarkerItem, type ChatTimelineItem } from '../../chat/model';
import type { OutlineEntry } from '../../chat/outline';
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
  onResend: (text: string, requestKey?: string) => void;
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
            {timeline.flatMap((item) => {
              if (item.kind === 'marker') {
                return [<TimelineMarker key={item.id} item={item} />];
              }
              return [
                item.user && (
                  <MessageScrollerItem key={`user:${item.user.id}`} messageId={item.user.id} scrollAnchor>
                    <UserMessage message={item.user} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove} />
                  </MessageScrollerItem>
                ),
                ...item.runs.map((run) => {
                  const anchorId = anchorMessageId(run.message);
                  return (
                    <MessageScrollerItem key={run.id} messageId={anchorId}>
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
                        onViewAction={handleViewAction}
                      />
                    </MessageScrollerItem>
                  );
                }),
              ];
            })}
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
