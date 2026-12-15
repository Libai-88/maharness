import { useEffect, useState } from 'react';
import type { ChatMessage } from '../../types';
import { anchorMessageId, resolveAnchorMessageId, type ChatMarkerItem, type ChatTimelineItem } from '../../chat/model';
import { useViewActions, ViewNotice } from './view-actions';
import { UsersRound as IconParallel } from 'lucide-react';
import { materialApi, type MaterialCapabilities } from '../../material-api';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/components/ui/message-scroller';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { AssistantRun, UserMessage } from './message';
import WelcomeHero from './WelcomeHero';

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
}

function ScrollToMessage({ messageId }: { messageId: string | null }) {
  const { scrollToMessage } = useMessageScroller();
  useEffect(() => {
    if (!messageId) return;
    let cancelled = false;
    let frame = 0;
    const attempt = (remaining: number) => {
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const found = scrollToMessage(messageId, { align: 'center', behavior: 'auto' });
        if (!found && remaining > 0) attempt(remaining - 1);
      });
    };
    attempt(2);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [messageId, scrollToMessage]);
  return null;
}

function TimelineMarker({ item }: { item: ChatMarkerItem }) {
  return (
    <MessageScrollerItem messageId={item.id}>
      <Marker
        variant={item.marker === 'time' ? 'separator' : 'default'}
        className={cn(item.marker === 'time' && 'my-1')}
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
}: Props) {
  const capabilities = useMaterialCapabilities();
  const { viewNotice, handleViewAction } = useViewActions(onDraft);
  const focusAnchorId = resolveAnchorMessageId(timeline, focusMessageId);
  const hitClass = 'rounded-2xl bg-amber-50/70 ring-1 ring-amber-200/70 dark:bg-amber-950/20 dark:ring-amber-800/40';
  return (
    <MessageScrollerProvider defaultScrollPosition="end">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport aria-label="对话消息" preserveScrollOnPrepend>
          <MessageScrollerContent
            aria-busy={streaming}
            className="mx-auto w-full max-w-3xl min-w-0 gap-8 px-5 pt-5 pb-40 sm:px-8 sm:pt-9 sm:pb-44"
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
                  <MessageScrollerItem
                    key={`user:${item.user.id}`}
                    messageId={item.user.id}
                    scrollAnchor
                    data-search-hit={focusAnchorId === item.user.id ? 'true' : undefined}
                    className={cn(focusAnchorId === item.user.id && hitClass)}
                  >
                    <UserMessage message={item.user} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove} />
                  </MessageScrollerItem>
                ),
                ...item.runs.map((run) => {
                  const anchorId = anchorMessageId(run.message);
                  const hit = focusAnchorId === anchorId;
                  return (
                    <MessageScrollerItem
                      key={run.id}
                      messageId={anchorId}
                      data-search-hit={hit ? 'true' : undefined}
                      className={cn(hit && hitClass)}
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
                        onViewAction={handleViewAction}
                      />
                    </MessageScrollerItem>
                  );
                }),
              ];
            })}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {timeline.length > 0 && <MessageScrollerButton aria-label="回到底部" />}
        <ScrollToMessage messageId={focusAnchorId} />
      </MessageScroller>
      <ViewNotice text={viewNotice} />
    </MessageScrollerProvider>
  );
}
