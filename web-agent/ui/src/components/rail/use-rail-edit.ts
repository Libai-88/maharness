/**
 * use-rail-edit.ts —— 目录脊的行内重命名状态
 *
 * 双击 / F2 进入，Enter 提交、Esc 取消、失焦提交；用 ref 防「回车后又失焦」的重复提交。
 * 从 Sidebar 抽出来，既压小主组件，也让提交语义单独可读。
 */
import { useRef, useState } from 'react';
import type { Session } from '../../types';

export function useRailEdit(onRename: (id: string, title: string) => void) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const committed = useRef(false);

  const start = (session: Session) => {
    committed.current = false;
    setEditingId(session.id);
    setDraft(session.title || '');
  };

  /** 输入框拿到焦点时重新武装，允许这一轮正常提交。 */
  const arm = () => {
    committed.current = false;
  };

  const commit = () => {
    if (committed.current) return;
    committed.current = true;
    if (editingId && draft.trim()) onRename(editingId, draft.trim());
    setEditingId(null);
  };

  const cancel = () => {
    committed.current = true;
    setEditingId(null);
  };

  return { editingId, draft, setDraft, start, arm, commit, cancel };
}
