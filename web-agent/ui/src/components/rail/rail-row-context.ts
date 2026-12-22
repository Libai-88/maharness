/**
 * rail-row-context.ts —— 会话行的上下文
 *
 * 行组件只读不写；把 15 个回调与状态收成一个对象，列表与行组件之间就不必
 * 逐层展开 props。`unread` 预先算好，避免每行重复判断当前态。
 */
import type { Session } from '../../types';
import type { RailAttention } from './rail-attention';

export interface RailRowContext {
  activeId: string | null;
  managing: boolean;
  selected: Set<string>;
  streamingId?: string | null;
  editingId: string | null;
  draft: string;
  attention: (session: Session) => RailAttention | undefined;
  unread: (session: Session) => boolean;
  onDraft: (value: string) => void;
  onArm: () => void;
  onStartEdit: (session: Session) => void;
  onCommit: () => void;
  onCancel: () => void;
  onPick: (session: Session) => void;
  onToggle: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onArchive: (id: string, archived: boolean) => void;
  onDelete: (session: Session) => void;
}
