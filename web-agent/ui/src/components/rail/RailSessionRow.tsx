/**
 * RailSessionRow.tsx —— 目录脊的一条会话
 *
 * 三件事：正文两行（标题 + 短句）、右端页码列放时间、hover 时页码淡出换成 `⋯`。
 * 卡片下方不再保留 `pr-9`，`⋯` 与时间共用同一格，鼠标经过也不会把标题挤窄。
 */
import { Archive, MoreHorizontal, Pin, Trash2 } from 'lucide-react';
import { m, useIsPresent } from 'motion/react';
import { DURATION, EASE_SNAPPY, SPRING_SETTLE } from '../../motion/tokens';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Session } from '../../types';
import { displayTitle } from '../../voice';
import { attentionLabel, type RailAttention } from './rail-attention';
import { railTime, sessionPreview } from './rail-utils';

export interface RailRowProps {
  session: Session;
  active: boolean;
  managing: boolean;
  selected: boolean;
  unread: boolean;
  attention?: RailAttention;
  typing: boolean;
  editing: boolean;
  draft: string;
  onDraft: (value: string) => void;
  onArm: () => void;
  onStartEdit: () => void;
  onCommit: () => void;
  onCancel: () => void;
  onSelect: () => void;
  onToggleSelect: () => void;
  onPin: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

function RailRenameField({ draft, onDraft, onArm, onCommit, onCancel }: RailRowProps) {
  return (
    <Input
      className="ms-row-input"
      aria-label="重命名会话"
      value={draft}
      autoFocus
      onFocus={onArm}
      onChange={(event) => onDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onCommit();
        } else if (event.key === 'Escape') {
          onCancel();
        }
        event.stopPropagation();
      }}
      onBlur={onCommit}
    />
  );
}

function RailRowMain({ session, active, unread, attention, typing, managing, onSelect, onStartEdit }: RailRowProps) {
  return (
    <button
      type="button"
      className="ms-row-main"
      data-current={active}
      data-sidebar="menu-button"
      data-size="lg"
      aria-current={active ? 'page' : undefined}
      title={session.title || '新会话'}
      onClick={onSelect}
      onDoubleClick={() => {
        if (!managing) onStartEdit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'F2' && !managing) {
          event.preventDefault();
          onStartEdit();
        }
      }}
    >
      <span className="ms-row-body">
        <span className="ms-row-head">
          {unread ? <span className="ms-row-unread" role="img" aria-label="未读" /> : null}
          {attention ? (
            <span
              className="ms-row-attention"
              data-kind={attention.kind}
              role="img"
              aria-label={attentionLabel(attention.kind)}
              title={attentionLabel(attention.kind)}
            />
          ) : null}
          <span className="ms-row-title">{displayTitle(session.title)}</span>
        </span>
        <span className="ms-row-preview">
          {typing ? (
            <span className="ms-row-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : null}
          {sessionPreview(session, typing)}
        </span>
      </span>
      <span className="ms-row-time">{railTime(session.updatedAt)}</span>
    </button>
  );
}

function RailRowMenu({ session, onPin, onArchive, onDelete }: RailRowProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="ms-row-more" aria-label={`管理会话 ${displayTitle(session.title)}`}>
          <MoreHorizontal size={15} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={onPin}>
            <Pin />
            {session.pinned ? '取消置顶' : '置顶'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onArchive}>
            <Archive />
            {session.archived ? '移出归档' : '归档'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            删除
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function RailSessionRow(props: RailRowProps) {
  const { session, active, managing, selected, editing } = props;
  // 退场动画期间先让出「当前页」语义，避免出现两个 aria-current / 焦点目标。
  const isPresent = useIsPresent();
  const shownActive = active && isPresent;
  return (
    <m.li
      className="ms-row"
      data-managing={managing}
      data-selected={selected}
      data-motion="rail-row"
      layout="position"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0, transition: SPRING_SETTLE }}
      exit={{ opacity: 0, y: -4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } }}
    >
      {shownActive && !managing ? (
        <m.span
          layoutId="rail-row-tab"
          data-motion="rail-row-tab"
          className="ms-row-current-tab"
          aria-hidden="true"
          transition={SPRING_SETTLE}
        />
      ) : null}
      {editing ? (
        <RailRenameField {...props} />
      ) : (
        <>
          {managing ? (
            <Checkbox
              className="ms-row-check"
              checked={selected}
              onCheckedChange={() => props.onToggleSelect()}
              aria-label={`选择会话 ${displayTitle(session.title)}`}
            />
          ) : null}
          <RailRowMain {...props} active={shownActive} />
          {managing ? null : <RailRowMenu {...props} />}
        </>
      )}
    </m.li>
  );
}
