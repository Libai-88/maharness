/**
 * use-rail-select.ts —— 目录脊的批选状态
 *
 * 「进入批选 / 全选 / 单条勾选 / 退出」；
 * 确认弹窗与批量动作拆在 use-rail-confirm，两个 hook 各自守住 60 行。
 */
import { useMemo, useState } from 'react';
import type { Session } from '../../types';
import { selectionState } from './rail-utils';
import { useRailConfirm } from './use-rail-confirm';

export function useRailSelect({
  sessions,
  onBatchDelete,
  onBatchArchive,
  onDelete,
}: {
  sessions: Session[];
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  onDelete: (id: string) => void;
}) {
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const ids = useMemo(() => sessions.map((session) => session.id), [sessions]);
  const selection = selectionState(ids, selected);

  const exit = () => {
    setManaging(false);
    setSelected(new Set());
  };

  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () => setSelected(selection === 'all' ? new Set() : new Set(ids));

  const start = () => {
    setManaging(true);
    setSelected(new Set());
  };

  const confirm = useRailConfirm({ selected, onDelete, onBatchDelete, onBatchArchive, clear: exit });

  return { managing, selected, selection, start, exit, toggle, toggleAll, ...confirm };
}
