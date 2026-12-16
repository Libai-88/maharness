import { CheckCircle2, Plus, RefreshCw } from 'lucide-react';
import type { WorkbenchItem, WorkbenchSummary } from '../../workbench-api';
import { todoSections, type TodoSection } from '../../workbench';
import { Button } from '../ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty';
import { Input } from '../ui/input';
import TodoItemRow from './TodoItemRow';

interface Props {
  summary: WorkbenchSummary;
  quick: string;
  busy: string | null;
  onQuickChange: (value: string) => void;
  onAdd: () => void;
  onExecute: (item: WorkbenchItem) => void;
  onComplete: (item: WorkbenchItem) => void;
  onChanged: () => Promise<void>;
}

function QuickAddForm({ quick, busy, onQuickChange, onAdd }: Pick<Props, 'quick' | 'busy' | 'onQuickChange' | 'onAdd'>) {
  return (
    <form
      className="mt-4 flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd();
      }}
    >
      <Input
        id="workbench-quick-add"
        aria-label="新增事项"
        placeholder="写下一件事……（回车记下，时间可稍后补）"
        value={quick}
        onChange={(event) => onQuickChange(event.target.value)}
        className="h-9 border-border/70 bg-background/70 text-sm"
      />
      <Button type="submit" size="sm" disabled={!quick.trim() || busy !== null} className="shrink-0">
        {busy === 'add' ? <RefreshCw className="animate-spin" /> : <Plus />}
        添加
      </Button>
    </form>
  );
}

function TodoEmpty() {
  return (
    <Empty className="py-8">
      <EmptyHeader>
        <CheckCircle2 />
        <EmptyTitle>今天没有待办</EmptyTitle>
        <EmptyDescription>写下一件事，或者去对话里让 maharness 帮你拆解今天。</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function TodoGroup({
  section,
  busy,
  onExecute,
  onComplete,
  onChanged,
}: Pick<Props, 'busy' | 'onExecute' | 'onComplete' | 'onChanged'> & { section: TodoSection }) {
  const overdue = section.key === 'overdue';
  return (
    <section
      data-testid={`workbench-group-${section.key}`}
      aria-label={section.title}
      className={overdue ? 'border-l-2 border-destructive/60 pl-3' : undefined}
    >
      <div className="flex items-baseline justify-between gap-2 pb-1">
        <div className="flex items-baseline gap-2">
          <h3 className={`text-xs font-semibold tracking-[0.08em] ${overdue ? 'text-state-danger' : 'text-foreground/80'}`}>
            {section.title}
          </h3>
          <span className="text-xs tabular-nums text-muted-foreground">{section.items.length}</span>
        </div>
        <p className="hidden text-[11px] text-muted-foreground sm:block">{section.hint}</p>
      </div>
      <ul className="divide-y divide-border/60">
        {section.items.map((item) => (
          <TodoItemRow
            key={item.id}
            item={item}
            overdue={overdue}
            busy={busy === item.id}
            onExecute={onExecute}
            onComplete={onComplete}
            onChanged={onChanged}
          />
        ))}
      </ul>
    </section>
  );
}

export default function TodoLedger({ summary, quick, busy, onQuickChange, onAdd, onExecute, onComplete, onChanged }: Props) {
  const sections = todoSections(summary);
  const total = sections.reduce((count, section) => count + section.items.length, 0);
  return (
    <section
      data-testid="workbench-todo"
      className="rounded-[20px] border border-border/80 bg-card px-4 py-5 shadow-[var(--shadow-2xs)] sm:px-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/60 pb-4">
        <div>
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">今日与待办</p>
          <p className="mt-1 text-sm text-muted-foreground">按时间分组，先处理逾期和今天。</p>
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">{total ? `共 ${total} 件` : '桌面清空'}</span>
      </div>
      <QuickAddForm quick={quick} busy={busy} onQuickChange={onQuickChange} onAdd={onAdd} />
      {sections.length === 0 ? (
        <TodoEmpty />
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          {sections.map((section) => (
            <TodoGroup
              key={section.key}
              section={section}
              busy={busy}
              onExecute={onExecute}
              onComplete={onComplete}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
    </section>
  );
}
