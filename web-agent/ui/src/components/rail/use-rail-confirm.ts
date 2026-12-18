/**
 * use-rail-confirm.ts —— 目录脊的确认弹窗状态
 *
 * 单条删除、批量删除、批量归档的文案与旧实现逐字一致；
 * 只负责「问一句」，真正执行仍走 Sidebar 传进来的回调。
 */
import { useState } from 'react';
import type { Session } from '../../types';
import { displayTitle } from '../../voice';
import type { RailConfirmState } from './RailConfirm';

export function useRailConfirm({
  selected,
  onDelete,
  onBatchDelete,
  onBatchArchive,
  clear,
}: {
  selected: Set<string>;
  onDelete: (id: string) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  clear: () => void;
}) {
  const [confirm, setConfirm] = useState<RailConfirmState | null>(null);

  const askDelete = (session: Session) =>
    setConfirm({
      text: `删掉「${displayTitle(session.title)}」这段对话？删了就找不回来了。`,
      okText: '删除',
      danger: true,
      onOk: () => onDelete(session.id),
    });

  const batchDelete = () => {
    if (!selected.size) return;
    const count = selected.size;
    setConfirm({
      text: `删掉这 ${count} 段对话？删了就找不回来了。`,
      okText: '删除',
      danger: true,
      onOk: () => {
        onBatchDelete([...selected]);
        clear();
      },
    });
  };

  const batchArchive = () => {
    if (!selected.size) return;
    const count = selected.size;
    setConfirm({
      text: `把这 ${count} 段对话收进归档？之后随时能翻出来。`,
      okText: '归档',
      onOk: () => {
        onBatchArchive([...selected]);
        clear();
      },
    });
  };

  return { confirm, askDelete, batchDelete, batchArchive, closeConfirm: () => setConfirm(null) };
}
