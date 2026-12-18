/**
 * RailBatchFoot.tsx —— 选择态的底部动作条
 *
 * 归档 / 删除 / 完成，文案与旧实现一致；未选中时前两个禁用。
 * 单独成文件，避免脊脚在「值班」与「整理」两种形态间挤成一个巨型组件。
 */
import { Archive, Trash2 } from 'lucide-react';

export default function RailBatchFoot({
  selectedCount,
  onArchive,
  onDelete,
  onDone,
}: {
  selectedCount: number;
  onArchive: () => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  return (
    <div className="ms-batch-foot">
      <button type="button" className="ms-batch-btn" onClick={onArchive} disabled={!selectedCount}>
        <Archive size={14} aria-hidden="true" />
        归档
      </button>
      <button type="button" className="ms-batch-btn ms-batch-danger" onClick={onDelete} disabled={!selectedCount}>
        <Trash2 size={14} aria-hidden="true" />
        删除
      </button>
      <button type="button" className="ms-batch-btn ms-batch-done" onClick={onDone}>
        完成
      </button>
    </div>
  );
}
