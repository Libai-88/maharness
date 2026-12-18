import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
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

function EditSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="todo-edit-section">
      <h3 className="todo-edit-section-title">{title}</h3>
      {children}
    </section>
  );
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
    </FieldGroup>
  );
}

function EditSchedule({ editing, setEditing }: Pick<EditProps, 'editing' | 'setEditing'>) {
  return (
    <FieldGroup className="todo-edit-schedule">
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
    <FieldGroup className="todo-edit-planning">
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
    <FieldGroup className="todo-edit-materials">
      <Field>
        <FieldLabel htmlFor="item-files">关联资料（最多10个）</FieldLabel>
        <div className="todo-file-zone">
          <Input
            id="item-files"
            className="todo-file-input"
            type="file"
            multiple
            disabled={busy}
            onChange={(e) => void attachFiles(e.target.files)}
          />
          {editing.materials.map((ref) => (
            <div key={ref.id} className="todo-material-row">
              <span className="min-w-0 flex-1 truncate text-xs">{names[ref.id] ?? '读取文件名称…'}</span>
              <Button type="button" size="sm" variant="ghost" className="todo-action todo-action--quiet" onClick={() => remove(ref.id)}>
                移除
              </Button>
            </div>
          ))}
        </div>
      </Field>
      <Field>
        <FieldLabel htmlFor="workspace-path">工作区文件路径</FieldLabel>
        <div className="todo-path-row">
          <Input id="workspace-path" value={workspacePath} onChange={(e) => setWorkspacePath(e.target.value)} />
          <Button
            type="button"
            variant="outline"
            className="todo-path-register"
            disabled={busy || !workspacePath.trim() || editing.materials.length >= 10}
            onClick={() => void register()}
          >
            关联工作区文件
          </Button>
        </div>
      </Field>
    </FieldGroup>
  );
}

function EditForm(props: EditProps) {
  const { editing, setEditing, projects, names, busy, workspacePath, setWorkspacePath, attachFiles, mutate, save } = props;
  return (
    <form onSubmit={save} className="todo-edit-form">
      <EditSection title="01 写什么">
        <EditBasics editing={editing} setEditing={setEditing} />
      </EditSection>
      <EditSection title="02 排到哪天">
        <EditSchedule editing={editing} setEditing={setEditing} />
      </EditSection>
      <EditSection title="03 归到哪类">
        <EditPlanning editing={editing} setEditing={setEditing} projects={projects} />
      </EditSection>
      <EditSection title="04 附上资料">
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
      </EditSection>
      <div className="todo-edit-foot">
        <Button className="todo-edit-save" disabled={busy || !editing.title.trim()} type="submit">
          保存
        </Button>
      </div>
    </form>
  );
}

export default function ItemEditDialog(props: Omit<EditProps, 'editing'> & { editing?: Row; onClose: () => void }) {
  const { editing, busy, onClose } = props;
  return (
    <Dialog open={!!editing} onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="todo-hub todo-dialog todo-dialog--edit max-h-[90dvh] overflow-auto">
        <DialogHeader>
          <p className="todo-dialog-eyebrow" aria-hidden="true">
            改写事项
          </p>
          <DialogTitle>编辑事项</DialogTitle>
        </DialogHeader>
        {editing && <EditForm {...props} editing={editing} />}
      </DialogContent>
    </Dialog>
  );
}
