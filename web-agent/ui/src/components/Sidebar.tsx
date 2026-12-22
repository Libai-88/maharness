import { memo } from 'react';
import type { Session } from '../types';
import { useSidebar } from '@/components/ui/sidebar';
import RailShell from './rail/RailShell';
import { useRailEdit } from './rail/use-rail-edit';
import { useRailAttention } from './rail/use-rail-attention';
import { useRailReads } from './rail/use-rail-reads';
import { useRailSelect } from './rail/use-rail-select';
import type { RailRowContext } from './rail/rail-row-context';
import type { SidebarProps } from './rail/rail-props';
import { isUnread, railGroups } from './rail/rail-utils';
import './rail/rail-theme.css';

export default memo(function Sidebar(props: SidebarProps) {
  const { setOpenMobile } = useSidebar();
  const edit = useRailEdit(props.onRename);
  const desk = useRailSelect({
    sessions: props.sessions,
    onBatchDelete: props.onBatchDelete,
    onBatchArchive: props.onBatchArchive,
    onDelete: props.onDelete,
  });
  const { reads, markRead } = useRailReads(props.activeId);
  const { attention, visibleSessions, attentionCount, attentionOnly, toggleAttention } = useRailAttention(props.sessions);
  const groups = railGroups(visibleSessions);

  const closeMobile = () => setOpenMobile(false);
  const pick = (session: Session) => {
    if (desk.managing) {
      desk.toggle(session.id);
      return;
    }
    markRead(session.id);
    props.onSelect(session.id);
    closeMobile();
  };

  const ctx: RailRowContext = {
    activeId: props.activeId,
    managing: desk.managing,
    selected: desk.selected,
    streamingId: props.streamingId,
    editingId: edit.editingId,
    draft: edit.draft,
    attention: (session) => attention[session.id],
    unread: (session) => isUnread(session, { activeId: props.activeId, managing: desk.managing, reads }),
    onDraft: edit.setDraft,
    onArm: edit.arm,
    onStartEdit: edit.start,
    onCommit: edit.commit,
    onCancel: edit.cancel,
    onPick: pick,
    onToggle: desk.toggle,
    onPin: props.onPin,
    onArchive: props.onArchive,
    onDelete: desk.askDelete,
  };

  return (
    <RailShell
      {...props}
      sessions={visibleSessions}
      desk={desk}
      edit={edit}
      groups={groups}
      ctx={ctx}
      closeMobile={closeMobile}
      attentionCount={attentionCount}
      attentionOnly={attentionOnly}
      onToggleAttention={toggleAttention}
    />
  );
});
