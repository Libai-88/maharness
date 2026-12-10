import { useEffect, useState } from 'react';
import type { ChatMessage } from '../../types';
import type { ChatTimelineItem } from '../../chat/model';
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
} from '@/components/ui/message-scroller';
import { cn } from '@/lib/utils';
import { AssistantRun, UserMessage } from './message';
import WelcomeHero from './WelcomeHero';

interface Props {
  timeline: ChatTimelineItem[];
  hasModels: boolean;
  onSend: (text: string) => void;
  onDraft?: (text: string) => void;
  canResend: boolean;
  onResend: (text: string) => void;
  modelTag: string;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
  pattedId?: string | null;
  onPat: (id: string) => void;
  onQuote: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
  greet: string;
  streaming: boolean;
  onOpenSettings?: () => void;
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
}: Props) {
  const capabilities = useMaterialCapabilities();
  const { viewNotice, handleViewAction } = useViewActions(onSend, onDraft);
  return (
    <MessageScrollerProvider defaultScrollPosition="end">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport aria-label="对话消息">
          <MessageScrollerContent
            aria-busy={streaming}
            className="mx-auto w-full max-w-3xl min-w-0 gap-8 px-5 pt-5 pb-40 sm:px-8 sm:pt-9 sm:pb-44"
          >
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
                return [
                  <MessageScrollerItem key={item.id} messageId={item.id}>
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
                  </MessageScrollerItem>,
                ];
              }

              return [
                item.user && (
                  <MessageScrollerItem key={`user:${item.user.id}`} messageId={item.user.id} scrollAnchor>
                    <UserMessage message={item.user} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove} />
                  </MessageScrollerItem>
                ),
                ...item.runs.map((run) => (
                  <MessageScrollerItem key={run.id} messageId={run.id}>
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
                )),
              ];
            })}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {timeline.length > 0 && <MessageScrollerButton aria-label="回到底部" />}
      </MessageScroller>
      <ViewNotice text={viewNotice} />
    </MessageScrollerProvider>
  );
}
