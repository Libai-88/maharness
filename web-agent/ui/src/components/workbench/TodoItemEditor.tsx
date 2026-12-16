import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import type { WorkbenchItem } from '../../workbench-api';
import { Button } from '../ui/button';
import { Field, FieldLabel } from '../ui/field';
import { Input } from '../ui/input';

interface Props {
  item: WorkbenchItem;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export default function TodoItemEditor({ item, onClose, onSaved }: Props) {
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.due ?? '');
  const [dueTime, setDueTime] = useState(item.dueTime ?? '');
  const [note, setNote] = useState(item.note ?? '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ revision: item.revision, title, due, dueTime, note }),
      });
      onClose();
      await onSaved();
    } catch (reason) {
      toast.error(String(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="mt-2 ml-8 rounded-xl border border-border/70 bg-background/70 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,.7fr)_minmax(0,.7fr)]">
        <Field>
          <FieldLabel htmlFor={`title-${item.id}`}>事项</FieldLabel>
          <Input id={`title-${item.id}`} value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`due-${item.id}`}>日期</FieldLabel>
          <Input id={`due-${item.id}`} type="date" value={due} onChange={(event) => setDue(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`time-${item.id}`}>时间</FieldLabel>
          <Input id={`time-${item.id}`} type="time" value={dueTime} onChange={(event) => setDueTime(event.target.value)} />
        </Field>
      </div>
      <Field className="mt-2">
        <FieldLabel htmlFor={`note-${item.id}`}>备注</FieldLabel>
        <Input id={`note-${item.id}`} value={note} onChange={(event) => setNote(event.target.value)} />
      </Field>
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={saving}>
          取消
        </Button>
        <Button size="xs" disabled={!title.trim() || saving}>
          保存
        </Button>
      </div>
    </form>
  );
}
