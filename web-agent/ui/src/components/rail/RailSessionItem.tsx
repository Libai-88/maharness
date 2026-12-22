/**
 * RailSessionItem.tsx —— 目录脊里的一行会话
 *
 * 只负责把 RailSessionRow 需要的 15 个入参从上下文里取出来；
 * 单独成组件是为了让列表函数保持短小，逻辑仍在 Sidebar / hooks 里。
 */
import type { Session } from '../../types';
import RailSessionRow from './RailSessionRow';
import type { RailRowContext } from './rail-row-context';

export default function RailSessionItem({ session, ctx }: { session: Session; ctx: RailRowContext }) {
  return (
    <RailSessionRow
      session={session}
      active={session.id === ctx.activeId}
      managing={ctx.managing}
      selected={ctx.selected.has(session.id)}
      unread={ctx.unread(session)}
      attention={ctx.attention(session)}
      typing={ctx.streamingId === session.id}
      editing={ctx.editingId === session.id}
      draft={ctx.draft}
      onDraft={ctx.onDraft}
      onArm={ctx.onArm}
      onStartEdit={() => ctx.onStartEdit(session)}
      onCommit={ctx.onCommit}
      onCancel={ctx.onCancel}
      onSelect={() => ctx.onPick(session)}
      onToggleSelect={() => ctx.onToggle(session.id)}
      onPin={() => ctx.onPin(session.id, !session.pinned)}
      onArchive={() => ctx.onArchive(session.id, !session.archived)}
      onDelete={() => ctx.onDelete(session)}
    />
  );
}
