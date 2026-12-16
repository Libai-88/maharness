import { Check, Pencil, Play } from 'lucide-react';
import { useState } from 'react';
import { formatItemMeta } from '../../workbench';
import type { WorkbenchItem } from '../../workbench-api';
import { Button } from '../ui/button';
import TodoItemEditor from './TodoItemEditor';

interface Props {
  item: WorkbenchItem;
  overdue?: boolean;
  busy: boolean;
  onExecute: (item: WorkbenchItem) => void;
  onComplete: (item: WorkbenchItem) => void;
  onChanged: () => Promise<void>;
}

export default function TodoItemRow({ item, overdue = false, busy, onExecute, onComplete, onChanged }: Props) {
  const [editing, setEditing] = useState(false);
  return (
    <li data-testid="workbench-item" className="group/item py-2.5">
      <div className="flex items-start gap-3">
        <button
          type="button"
          aria-label={`完成 ${item.title}`}
          disabled={busy}
          onClick={() => onComplete(item)}
          className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-border text-transparent transition-[color,border-color,background-color] duration-[var(--motion-fast)] hover:border-state-success hover:text-state-success focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
        >
          <Check className="size-3" aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={item.title}>
            {item.title}
          </p>
          <p className={`mt-0.5 truncate text-xs ${overdue ? 'text-state-danger' : 'text-muted-foreground'}`}>{formatItemMeta(item)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onExecute(item)}
            disabled={busy}
            aria-label={`现在执行 ${item.title}`}
          >
            <Play className="size-3" aria-hidden="true" />
            <span className="hidden sm:inline">执行</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground opacity-100 transition-opacity duration-[var(--motion-fast)] hover:text-foreground md:pointer-events-none md:opacity-0 md:group-focus-within/item:pointer-events-auto md:group-focus-within/item:opacity-100 md:group-hover/item:pointer-events-auto md:group-hover/item:opacity-100"
            onClick={() => setEditing((value) => !value)}
            disabled={busy}
            aria-label={`编辑 ${item.title}`}
          >
            <Pencil className="size-3" aria-hidden="true" />
            <span className="hidden sm:inline">编辑</span>
          </Button>
        </div>
      </div>
      {editing && <TodoItemEditor item={item} onClose={() => setEditing(false)} onSaved={onChanged} />}
    </li>
  );
}
