import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldLabel, FieldDescription, FieldGroup } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '../../api';
import type { Material } from '../../material-api';
import { Choice } from '../workbench/shared';
import type { Row } from './types';

const priorities: [string, string][] = [
  ['1', '紧急'],
  ['2', '高'],
  ['3', '中'],
  ['4', '低'],
];
const repeats: [string, string][] = [
  ['', '不重复'],
  ['daily', '每天'],
  ['weekdays', '工作日'],
  ['weekly', '每周'],
  ['monthly', '每月'],
];

interface EditProps {
  editing: Row;
  setEditing: (next: Row) => void;
  projects: { id: string; name: string }[];
  names: Record<string, string>;
  busy: boolean;
  workspacePath: string;
  setWorkspacePath: (value: string) => void;
  attachFiles: (files: FileList | null) => Promise<void>;
  mutate: (fn: () => Promise<unknown>) => Promise<boolean>;
  save: (event: FormEvent) => void;
}

function EditBasics({ editing, setEditing }: Pick<EditProps, 'editing' | 'setEditing'>) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="item-title">标题</FieldLabel>
        <Input id="item-title" value={editing.title} maxLength={200} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="item-note">说明</FieldLabel>
        <Textarea id="item-note" value={editing.note} maxLength={2000} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="item-due">日期</FieldLabel>
        <Input
          id="item-due"
          type="date"
          value={editing.due}
          onChange={(e) => setEditing({ ...editing, due: e.target.value, ...(!e.target.value ? { dueTime: '' } : {}) })}
        />
        <FieldDescription>仅记录安排；不会提醒或到点自动执行。</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="item-time">时间（可选）</FieldLabel>
        <Input
          id="item-time"
          type="time"
          disabled={!editing.due}
          value={editing.dueTime ?? ''}
          onChange={(e) => setEditing({ ...editing, dueTime: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="item-zone">时区</FieldLabel>
        <Input id="item-zone" value={editing.timeZone} onChange={(e) => setEditing({ ...editing, timeZone: e.target.value })} />
      </Field>
    </FieldGroup>
  );
}

function EditPlanning({ editing, setEditing, projects }: Pick<EditProps, 'editing' | 'setEditing' | 'projects'>) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel>优先级</FieldLabel>
        <Choice
          label="事项优先级"
          value={String(editing.prio)}
          onChange={(value) => setEditing({ ...editing, prio: Number(value) })}
          options={priorities}
        />
      </Field>
      <Field>
        <FieldLabel>项目</FieldLabel>
        <Select value={editing.pid || '__none'} onValueChange={(value) => setEditing({ ...editing, pid: value === '__none' ? '' : value })}>
          <SelectTrigger aria-label="事项项目">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="__none">无项目</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel>重复</FieldLabel>
        <Choice label="事项重复" value={editing.repeat} onChange={(value) => setEditing({ ...editing, repeat: value })} options={repeats} />
      </Field>
    </FieldGroup>
  );
}

function EditMaterials(
  props: Pick<EditProps, 'editing' | 'setEditing' | 'names' | 'busy' | 'workspacePath' | 'setWorkspacePath' | 'attachFiles' | 'mutate'>,
) {
  const { editing, setEditing, names, busy, workspacePath, setWorkspacePath, attachFiles, mutate } = props;
  const remove = (id: string) => setEditing({ ...editing, materials: editing.materials.filter((value) => value.id !== id) });
  const register = () =>
    mutate(async () => {
      const material = await api<Material>('/api/materials/register', { method: 'POST', body: JSON.stringify({ path: workspacePath }) });
      setEditing({ ...editing, materials: [...editing.materials, { id: material.id, version: material.version }] });
      setWorkspacePath('');
    });
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="item-files">关联资料（最多10个）</FieldLabel>
        <Input id="item-files" type="file" multiple disabled={busy} onChange={(e) => void attachFiles(e.target.files)} />
        {editing.materials.map((ref) => (
          <div key={ref.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs">{names[ref.id] ?? '读取文件名称…'}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => remove(ref.id)}>
              移除
            </Button>
          </div>
        ))}
      </Field>
      <Field>
        <FieldLabel htmlFor="workspace-path">工作区文件路径</FieldLabel>
        <Input id="workspace-path" value={workspacePath} onChange={(e) => setWorkspacePath(e.target.value)} />
        <Button
          type="button"
          variant="outline"
          disabled={busy || !workspacePath.trim() || editing.materials.length >= 10}
          onClick={() => void register()}
        >
          关联工作区文件
        </Button>
      </Field>
    </FieldGroup>
  );
}

function EditForm(props: EditProps) {
  const { editing, setEditing, projects, names, busy, workspacePath, setWorkspacePath, attachFiles, mutate, save } = props;
  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <EditBasics editing={editing} setEditing={setEditing} />
      <EditPlanning editing={editing} setEditing={setEditing} projects={projects} />
      <EditMaterials
        editing={editing}
        setEditing={setEditing}
        names={names}
        busy={busy}
        workspacePath={workspacePath}
        setWorkspacePath={setWorkspacePath}
        attachFiles={attachFiles}
        mutate={mutate}
      />
      <Button disabled={busy || !editing.title.trim()} type="submit">
        保存
      </Button>
    </form>
  );
}

export default function ItemEditDialog(props: Omit<EditProps, 'editing'> & { editing?: Row; onClose: () => void }) {
  const { editing, busy, onClose } = props;
  return (
    <Dialog open={!!editing} onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-auto">
        <DialogHeader>
          <DialogTitle>编辑事项</DialogTitle>
        </DialogHeader>
        {editing && <EditForm {...props} editing={editing} />}
      </DialogContent>
    </Dialog>
  );
}
