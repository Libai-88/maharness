/**
 * ui/src/components/SessionHeader.tsx —— 会话标题 / 当前项目 / 连接状态 / 会话分支与导出入口
 *
 * 从 AppView 的 header 拆出：项目名、流式状态和连接状态都是纯展示，
 * 不该占用 AppView 主函数的行数与圈复杂度。
 */
import { memo } from 'react';
import SessionBranchMenu from './SessionBranchMenu';
import SessionStatusOrb from './SessionStatusOrb';
import type { Session } from '../types';
import { AGENT_NAME, sys } from '../voice';

function SessionHeader({
  session,
  projectName,
  liveState,
  streaming,
  activity,
  streamStatus,
  groupMemberCount,
  awaitingUser,
  outlineSlotRef,
}: {
  session?: Session | null;
  projectName?: string;
  liveState: 'open' | 'down';
  streaming: boolean;
  activity: string | null;
  streamStatus: string | null;
  groupMemberCount: number;
  awaitingUser?: boolean;
  outlineSlotRef?: (node: HTMLDivElement | null) => void;
}) {
  const title = session?.title;
  const workspace = session?.workspace;
  return (
    <div className="chat-session-header min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="chat-session-title truncate text-[14.5px] leading-tight font-semibold tracking-[-0.015em]">{title ?? '新会话'}</div>
        {session && <SessionBranchMenu session={session} />}
        <div ref={outlineSlotRef} className="flex shrink-0 items-center" />
      </div>
      <div
        className="chat-session-meta mt-1 flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-foreground"
        data-live={liveState}
      >
        <SessionStatusOrb liveState={liveState} streaming={streaming} activity={activity} awaitingUser={awaitingUser} />
        <span className="chat-session-status shrink-0 truncate" data-testid="connection-status" data-state={liveState}>
          {liveState === 'down'
            ? sys.offline
            : streaming
              ? (activity ?? streamStatus ?? sys.started)
              : groupMemberCount
                ? `${groupMemberCount} 位帮手协作中`
                : `${AGENT_NAME} · 在线`}
        </span>
        {workspace && (
          <>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="chat-session-workspace min-w-0 truncate" title={workspace}>
              {projectName ?? workspace}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export default memo(SessionHeader);
