import type { RunInfo } from '../../run-api';
import { Button } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import type { Row } from './types';

/** 事项卡片底部动作：按生命周期只暴露当前可用的操作 */
export default function ItemActions({
  item,
  busy,
  activeRun,
  onEdit,
  onExecute,
  onPatch,
}: {
  item: Row;
  busy: boolean;
  activeRun?: RunInfo;
  onEdit: () => void;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}) {
  return (
    <CardFooter className="flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={onEdit}>
        编辑
      </Button>
      {item.lifecycle === 'todo' && (
        <Button size="sm" disabled={busy} onClick={onExecute}>
          {activeRun ? '查看执行' : '现在执行'}
        </Button>
      )}
      {item.lifecycle === 'review' && (
        <Button size="sm" disabled={busy} onClick={() => onPatch({ lifecycle: 'done' })}>
          确认完成
        </Button>
      )}
      {item.lifecycle === 'todo' && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onPatch({ lifecycle: 'done' })}>
          标记完成
        </Button>
      )}
      {['done', 'archived', 'review'].includes(item.lifecycle) && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onPatch({ lifecycle: 'todo' })}>
          重新打开
        </Button>
      )}
      {item.lifecycle !== 'archived' && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onPatch({ lifecycle: 'archived' })}>
          归档
        </Button>
      )}
    </CardFooter>
  );
}
