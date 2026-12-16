/**
 * ui/src/components/SessionHeader.tsx —— 会话标题 / 当前项目 / 连接状态
 *
 * 从 AppView 的 header 拆出：项目名、流式状态和连接状态都是纯展示，
 * 不该占用 AppView 主函数的行数与圈复杂度。
 */
import { AGENT_NAME, sys } from '../voice';
import { cn } from '@/lib/utils';

export default function SessionHeader({
  title,
  workspace,
  projectName,
  liveState,
  streaming,
  activity,
  streamStatus,
  groupMemberCount,
  outlineSlotRef,
}: {
  title?: string;
  workspace?: string;
  projectName?: string;
  liveState: 'open' | 'down';
  streaming: boolean;
  activity: string | null;
  streamStatus: string | null;
  groupMemberCount: number;
  outlineSlotRef?: (node: HTMLDivElement | null) => void;
}) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="truncate text-[15px] leading-tight font-medium tracking-[-0.01em]">{title ?? '新会话'}</div>
        <div ref={outlineSlotRef} className="flex shrink-0 items-center" />
      </div>
      {workspace && (
        <div className="truncate text-xs text-muted-foreground" title={workspace}>
          {projectName ?? workspace}
        </div>
      )}
      <div className="mt-1 flex items-center gap-1.5 text-[12px] leading-4 text-muted-foreground">
        <span className={cn('size-1.5 rounded-full', liveState === 'down' ? 'bg-destructive' : 'bg-[var(--brand-secondary)]')} />
        <span className="truncate" data-testid="connection-status" data-state={liveState}>
          {liveState === 'down'
            ? sys.offline
            : streaming
              ? (activity ?? streamStatus ?? sys.started)
              : groupMemberCount
                ? `${groupMemberCount} 位帮手协作中`
                : `${AGENT_NAME} · 在线`}
        </span>
      </div>
    </div>
  );
}
