import { live, type Task, type WorkbenchState } from '../../../../plugins/workbench/model';
import { wouldCreateDependencyCycle } from '../../../../plugins/workbench/dependencies';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { TagsField } from './RecordEditorMisc';
import { Choice, type Localize } from './shared';
import { Plus, X } from 'lucide-react';

export interface FieldsProps {
  L: Localize;
  fieldId: (name: string) => string;
  data: WorkbenchState;
}

interface TaskProps extends FieldsProps {
  task: Task;
  setTask: (next: Task) => void;
  attempted: boolean;
  valid: boolean;
  tags: string;
  setTags: (value: string) => void;
}

function SectionHead({ no, children }: { no: string; children: string }) {
  return (
    <p className="wb-editor-section-head">
      <b aria-hidden>{no}</b>
      <span>{children}</span>
    </p>
  );
}

function TaskCore({ L, fieldId, task, setTask, attempted, valid }: TaskProps) {
  return (
    <section className="wb-editor-section">
      <SectionHead no="01">{L('基本', 'BASICS')}</SectionHead>
      <Field data-invalid={attempted && !valid}>
        <FieldLabel htmlFor={fieldId('title')}>{L('标题', 'Title')}</FieldLabel>
        <Input
          id={fieldId('title')}
          value={task.title}
          onChange={(event) => setTask({ ...task, title: event.target.value })}
          required
          autoFocus
          aria-invalid={attempted && !valid}
          maxLength={200}
        />
      </Field>
      <div className="wb-editor-grid">
        <Field>
          <FieldLabel>{L('优先级', 'Priority')}</FieldLabel>
          <Choice
            label={L('优先级', 'Priority')}
            value={String(task.prio)}
            onChange={(value) => setTask({ ...task, prio: Number(value) })}
            options={[
              ['1', L('P1 紧急且重要', 'P1 Urgent and important')],
              ['2', L('P2 重要不紧急', 'P2 Important')],
              ['3', L('P3 紧急不重要', 'P3 Urgent')],
              ['4', L('P4 一般', 'P4 Low')],
            ]}
          />
        </Field>
        <Field>
          <FieldLabel>{L('状态', 'Status')}</FieldLabel>
          <Choice
            label={L('状态', 'Status')}
            value={task.status}
            onChange={(status) => setTask({ ...task, status })}
            options={[
              ['todo', L('未开始', 'To do')],
              ['doing', L('进行中', 'In progress')],
              ['wait', L('等待中', 'Waiting')],
              ['cancel', L('已取消', 'Cancelled')],
            ]}
          />
        </Field>
      </div>
    </section>
  );
}

function TaskDates({ L, fieldId, task, setTask }: Pick<TaskProps, 'L' | 'fieldId' | 'task' | 'setTask'>) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor={fieldId('start')}>{L('开始日期', 'Start date')}</FieldLabel>
        <Input id={fieldId('start')} type="date" value={task.start} onChange={(event) => setTask({ ...task, start: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor={fieldId('due')}>{L('截止日期', 'Due date')}</FieldLabel>
        <Input
          id={fieldId('due')}
          type="date"
          value={task.due}
          min={task.start || undefined}
          onChange={(event) => setTask({ ...task, due: event.target.value })}
        />
      </Field>
    </>
  );
}

function TaskDependencies({ L, data, task, setTask }: Pick<TaskProps, 'L' | 'data' | 'task' | 'setTask'>) {
  const selected = task.blockedBy ?? [];
  const candidates = data.tasks.filter((item) => item.id !== task.id && (live(item) || selected.includes(item.id)));
  const toggle = (id: string, checked: boolean) => {
    if (checked) {
      if (selected.includes(id) || selected.length >= 8 || wouldCreateDependencyCycle(data.tasks, task.id, id)) return;
      setTask({ ...task, blockedBy: [...selected, id] });
    } else {
      setTask({ ...task, blockedBy: selected.filter((item) => item !== id) });
    }
  };
  return (
    <Field>
      <FieldLabel>{L('前置任务（最多 8 个）', 'Blocked by (up to 8)')}</FieldLabel>
      {candidates.length ? (
        <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border p-2">
          {candidates.map((item) => {
            const checked = selected.includes(item.id);
            const cycle = !checked && wouldCreateDependencyCycle(data.tasks, task.id, item.id);
            return (
              <div key={item.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`blocked-${task.id}-${item.id}`}
                  checked={checked}
                  disabled={cycle || (!checked && selected.length >= 8)}
                  aria-label={item.title}
                  onCheckedChange={(value) => toggle(item.id, !!value)}
                />
                <span className={!live(item) ? 'truncate opacity-60' : 'truncate'}>{item.title}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{L('暂无可选前置任务', 'No other tasks available')}</p>
      )}
      {selected.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {L('未完成前置任务时，该任务无法标记完成。', 'This task cannot be completed while any blocker is still open.')}
        </p>
      )}
    </Field>
  );
}

function TaskPlan({ L, fieldId, data, task, setTask }: TaskProps) {
  return (
    <section className="wb-editor-section">
      <SectionHead no="02">{L('排期与归属', 'SCHEDULE & OWNER')}</SectionHead>
      <div className="wb-editor-grid">
        <TaskDates L={L} fieldId={fieldId} task={task} setTask={setTask} />
      </div>
      <Field>
        <FieldLabel>{L('关联项目', 'Project')}</FieldLabel>
        <Choice
          label={L('关联项目', 'Project')}
          value={task.pid}
          onChange={(pid) => setTask({ ...task, pid })}
          options={[['', L('未关联', 'Unlinked')], ...data.projects.map((p) => [p.id, p.name] as [string, string])]}
        />
      </Field>
      <TaskDependencies L={L} data={data} task={task} setTask={setTask} />
      <div className="wb-editor-grid">
        <Field>
          <FieldLabel>{L('重复', 'Repeat')}</FieldLabel>
          <Choice
            label={L('重复', 'Repeat')}
            value={task.repeat}
            onChange={(repeat) => setTask({ ...task, repeat })}
            options={[
              ['', L('不重复', 'Never')],
              ['daily', L('每天', 'Daily')],
              ['weekdays', L('工作日', 'Weekdays')],
              ['weekly', L('每周', 'Weekly')],
              ['monthly', L('每月', 'Monthly')],
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId('est')}>{L('预计番茄数', 'Estimated pomodoros')}</FieldLabel>
          <Input
            id={fieldId('est')}
            type="number"
            min={0}
            max={20}
            value={task.est}
            onChange={(event) => setTask({ ...task, est: Number(event.target.value) })}
          />
        </Field>
      </div>
    </section>
  );
}

function SubtasksField({ L, task, setTask }: Pick<TaskProps, 'L' | 'task' | 'setTask'>) {
  return (
    <Field>
      <FieldLabel>{L('子任务', 'Subtasks')}</FieldLabel>
      <FieldGroup className="gap-2">
        {task.subs.map((sub, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 子任务复用同一字段组，位置即身份
          <div className="wb-editor-subtask-row" key={index}>
            <Checkbox
              checked={sub.d}
              aria-label={`${L('完成子任务', 'Complete subtask')} ${index + 1}`}
              onCheckedChange={(checked) =>
                setTask({
                  ...task,
                  subs: task.subs.map((item, position) => (position === index ? { ...item, d: !!checked } : item)),
                })
              }
            />
            <Input
              aria-label={`${L('子任务', 'Subtask')} ${index + 1}`}
              value={sub.t}
              maxLength={80}
              onChange={(event) =>
                setTask({
                  ...task,
                  subs: task.subs.map((item, position) => (position === index ? { ...item, t: event.target.value } : item)),
                })
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={L('移除子任务', 'Remove subtask')}
              onClick={() => setTask({ ...task, subs: task.subs.filter((_, position) => position !== index) })}
            >
              <X aria-hidden />
            </Button>
          </div>
        ))}
      </FieldGroup>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        disabled={task.subs.length >= 9}
        onClick={() => setTask({ ...task, subs: [...task.subs, { t: '', d: false }] })}
      >
        <Plus data-icon="inline-start" aria-hidden />
        {L('添加子任务', 'Add subtask')}
      </Button>
    </Field>
  );
}

interface DetailProps {
  L: Localize;
  fieldId: (name: string) => string;
  task: Task;
  setTask: (next: Task) => void;
}

function TaskLinkNote({ L, fieldId, task, setTask }: DetailProps) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor={fieldId('link')}>{L('链接', 'Link')}</FieldLabel>
        <Input
          id={fieldId('link')}
          value={task.link}
          onChange={(event) => setTask({ ...task, link: event.target.value })}
          maxLength={2048}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={fieldId('note')}>{L('备注', 'Notes')}</FieldLabel>
        <Textarea
          id={fieldId('note')}
          value={task.note}
          onChange={(event) => setTask({ ...task, note: event.target.value })}
          rows={3}
          maxLength={2000}
        />
      </Field>
    </>
  );
}

function TaskExtras({ L, fieldId, task, setTask, tags, setTags }: TaskProps) {
  return (
    <section className="wb-editor-section">
      <SectionHead no="03">{L('补充', 'DETAILS')}</SectionHead>
      <TaskLinkNote L={L} fieldId={fieldId} task={task} setTask={setTask} />
      <SubtasksField L={L} task={task} setTask={setTask} />
      <TagsField L={L} fieldId={fieldId} tags={tags} setTags={setTags} />
    </section>
  );
}

export function TaskFields(props: TaskProps) {
  return (
    <>
      <TaskCore {...props} />
      <TaskPlan {...props} />
      <TaskExtras {...props} />
    </>
  );
}
