/**
 * RailBatchBar.tsx —— 选择态的全选条
 *
 * 文案与旧实现一致（`全选` / `N 已选`），只把底下的线换成石板蓝，
 * 让「在整理」和「在阅读」（苔绿当前项）一眼可分。
 */
import { Checkbox } from '@/components/ui/checkbox';

export default function RailBatchBar({
  selectedCount,
  allSelected,
  onToggleAll,
}: {
  selectedCount: number;
  allSelected: boolean;
  onToggleAll: () => void;
}) {
  return (
    <div className="ms-batch">
      <span className="ms-batch-all">
        <Checkbox
          aria-label="全选会话"
          checked={allSelected ? true : selectedCount ? 'indeterminate' : false}
          onCheckedChange={() => onToggleAll()}
        />
        全选
      </span>
      <span className="ms-batch-count">{selectedCount} 已选</span>
    </div>
  );
}
