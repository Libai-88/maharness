import { type ReactNode, useRef } from 'react';
import { m } from 'motion/react';
import { UsersRound as IconParallel } from 'lucide-react';
import { rise } from '../../motion/tokens';
import type { ChatMarkerItem, ChatRun, ChatTurn } from '../../chat/model';
import type { ViewAction } from '../../generated/ui';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { cn } from '@/lib/utils';
import { AssistantRun, UserMessage } from './message';
import type { ChatThreadProps } from './chat-thread-types';
import type { VirtualRow } from '../../chat/virtual-rows';

export interface TimelineRenderProps {
  freshKeys: ReadonlySet<string>;
  canResend: boolean;
  onResend: ChatThreadProps['onResend'];
  modelTag: string;
  squad?: ChatThreadProps['squad'];
  pattedId?: ChatThreadProps['pattedId'];
  onPat: (id: string) => void;
  onQuote: ChatThreadProps['onQuote'];
  onRemove?: ChatThreadProps['onRemove'];
  onViewAction: (action: ViewAction, values?: Record<string, unknown>) => void;
}

function EnterMotion({ fresh, children }: { fresh: boolean; children: ReactNode }) {
  // 历史行在挂载时就已确定不做入场：用普通 div，避免每条历史消息挂上 motion 订阅；
  // 新消息首次挂载时走 motion，之后 fresh 失效也不切换元素类型（防止卸载重挂导致闪烁）。
  const animated = useRef(fresh).current;
  if (!animated) {
    return (
      <div className="min-w-0" data-motion="message-enter" data-motion-fresh="false">
        {children}
      </div>
    );
  }
  return (
    <m.div
      className="min-w-0"
      data-motion="message-enter"
      data-motion-fresh={fresh ? 'true' : 'false'}
      variants={rise}
      initial="hidden"
      animate="visible"
    >
      {children}
    </m.div>
  );
}

export function userRowContent(turn: ChatTurn, p: TimelineRenderProps): ReactNode {
  if (!turn.user) return null;
  return (
    <EnterMotion fresh={p.freshKeys.has(`user:${turn.user.id}`)}>
      <UserMessage message={turn.user} canResend={p.canResend} onResend={p.onResend} onQuote={p.onQuote} onRemove={p.onRemove} />
    </EnterMotion>
  );
}

export function runRowContent(turn: ChatTurn, run: ChatRun, p: TimelineRenderProps): ReactNode {
  return (
    <EnterMotion fresh={p.freshKeys.has(`run:${run.id}`)}>
      <AssistantRun
        run={run}
        retryText={turn.user?.content}
        canResend={p.canResend}
        onResend={p.onResend}
        modelTag={p.modelTag}
        squad={p.squad}
        patted={p.pattedId === run.message.id}
        onPat={p.onPat}
        onQuote={p.onQuote}
        onRemove={p.onRemove}
        onViewAction={p.onViewAction}
      />
    </EnterMotion>
  );
}

export function markerRowContent(item: ChatMarkerItem): ReactNode {
  return (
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
  );
}

export function renderVirtualRow(row: VirtualRow, p: TimelineRenderProps): ReactNode {
  if (row.kind === 'marker') return markerRowContent(row.marker);
  if (row.kind === 'user') return userRowContent(row.turn, p);
  if (row.kind === 'run') return runRowContent(row.turn, row.run, p);
  return null;
}
