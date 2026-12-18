import type { RunInfo } from '../../run-api';
import { Button } from '@/components/ui/button';
import type { Row } from './types';

function PrimaryAction({
  item,
  busy,
  activeRun,
  onExecute,
  onPatch,
}: {
  item: Row;
  busy: boolean;
  activeRun?: RunInfo;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}) {
  if (item.lifecycle === 'todo') {
    return (
      <Button size="sm" className="todo-action todo-action--primary" disabled={busy} onClick={onExecute}>
        {activeRun ? '查看执行' : '现在执行'}
      </Button>
    );
  }
  if (item.lifecycle === 'review') {
    return (
      <Button size="sm" className="todo-action todo-action--primary" disabled={busy} onClick={() => onPatch({ lifecycle: 'done' })}>
        确认完成
      </Button>
    );
  }
  return null;
}

function SecondaryActions({ item, busy, onPatch }: { item: Row; busy: boolean; onPatch: (change: Record<string, unknown>) => void }) {
  return (
    <>
      {item.lifecycle === 'todo' && (
        <Button
          size="sm"
          variant="ghost"
          className="todo-action todo-action--quiet"
          disabled={busy}
          onClick={() => onPatch({ lifecycle: 'done' })}
        >
          标记完成
        </Button>
      )}
      {['done', 'archived', 'review'].includes(item.lifecycle) && (
        <Button
          size="sm"
          variant="outline"
          className="todo-action todo-action--edit"
          disabled={busy}
          onClick={() => onPatch({ lifecycle: 'todo' })}
        >
          重新打开
        </Button>
      )}
      {item.lifecycle !== 'archived' && (
        <Button
          size="sm"
          variant="ghost"
          className="todo-action todo-action--quiet"
          disabled={busy}
          onClick={() => onPatch({ lifecycle: 'archived' })}
        >
          归档
        </Button>
      )}
    </>
  );
}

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
    <div className="todo-entry-actions">
      <Button size="sm" variant="outline" className="todo-action todo-action--edit" onClick={onEdit}>
        编辑
      </Button>
      <PrimaryAction item={item} busy={busy} activeRun={activeRun} onExecute={onExecute} onPatch={onPatch} />
      <SecondaryActions item={item} busy={busy} onPatch={onPatch} />
    </div>
  );
}
