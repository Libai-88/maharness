import { Check, MoreHorizontal, Pause, Pencil, Play, TimerReset, Trash2 } from 'lucide-react';
import type { Automation } from '../../automation-api';
import { Button } from '../ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/dropdown-menu';

interface Props {
  item: Automation;
  busy: boolean;
  onConfirm: () => void;
  onRun: () => void;
  onPause: () => void;
  onResume: () => void;
  onEdit: () => void;
  onCancel: () => void;
}

function PrimaryAction({ item, busy, onConfirm, onRun, onResume }: Pick<Props, 'item' | 'busy' | 'onConfirm' | 'onRun' | 'onResume'>) {
  if (item.approval === 'pending') {
    return (
      <Button type="button" size="sm" onClick={onConfirm} disabled={busy}>
        <Check data-icon="inline-start" />
        确认
      </Button>
    );
  }
  if (item.state === 'active') {
    return (
      <Button type="button" size="sm" onClick={onRun} disabled={busy}>
        <Play data-icon="inline-start" />
        立即运行
      </Button>
    );
  }
  if (item.state === 'paused') {
    return (
      <Button type="button" size="sm" onClick={onResume} disabled={busy}>
        <TimerReset data-icon="inline-start" />
        恢复
      </Button>
    );
  }
  return null;
}

export default function AutomationActions({ item, busy, onConfirm, onRun, onPause, onResume, onEdit, onCancel }: Props) {
  return (
    <div className="flex items-center justify-end gap-1">
      <PrimaryAction item={item} busy={busy} onConfirm={onConfirm} onRun={onRun} onResume={onResume} />
      {item.approval !== 'pending' && item.state === 'active' && (
        <Button type="button" size="sm" variant="ghost" onClick={onPause} disabled={busy} aria-label="暂停">
          <Pause data-icon="inline-start" />
          <span className="hidden sm:inline">暂停</span>
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="更多操作" disabled={busy}>
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-32">
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil className="size-3.5" aria-hidden="true" />
            修改
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onCancel} disabled={busy}>
            <Trash2 className="size-3.5" aria-hidden="true" />
            取消
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
