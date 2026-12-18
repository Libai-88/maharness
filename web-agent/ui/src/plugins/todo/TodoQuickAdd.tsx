import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export default function TodoQuickAdd({
  quick,
  setQuick,
  loaded,
  busy,
  onSubmit,
}: {
  quick: string;
  setQuick: (value: string) => void;
  loaded: boolean;
  busy: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="todo-write">
      <span className="todo-write-plus" aria-hidden="true">
        +
      </span>
      <div className="todo-write-line">
        <Input
          aria-label="新增个人事项"
          className="todo-write-input"
          value={quick}
          onChange={(e) => setQuick(e.target.value)}
          placeholder="记录一件事…"
          maxLength={200}
        />
      </div>
      <span className="todo-write-hint" aria-hidden="true">
        <kbd className="todo-kbd">Enter</kbd>
        记入
      </span>
      <Button disabled={busy || !quick.trim() || !loaded} type="submit" className="todo-write-submit">
        添加
      </Button>
    </form>
  );
}
