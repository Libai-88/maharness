import { CheckSquare, FolderKanban, Lightbulb, Plus } from 'lucide-react';
import type { WorkbenchState } from '../../../../plugins/workbench/model';
import { live } from '../../../../plugins/workbench/model';
import type { Preferences } from './Tasks';
import { Choice, type Editor, type Localize } from './shared';
import { Button } from '@/components/ui/button';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';

interface ToggleProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  L: Localize;
}

export function SearchDialog({
  open,
  onOpenChange,
  L,
  data,
  edit,
}: ToggleProps & { data: WorkbenchState; edit: (editor: Editor) => void }) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={L('搜索工作台', 'Search workbench')}
      description={L('搜索任务、项目或灵感', 'Find tasks, projects or notes')}
    >
      <Command>
        <CommandInput placeholder={L('搜索任务、项目或灵感…', 'Search tasks, projects or notes…')} />
        <CommandList>
          <CommandEmpty>{L('没有匹配结果', 'No results found')}</CommandEmpty>
          <CommandGroup heading={L('操作', 'Actions')}>
            <CommandItem onSelect={() => edit({ kind: 'task' })}>
              <Plus />
              {L('新建任务', 'New task')}
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading={L('任务', 'Tasks')}>
            {data.tasks.map((task) => (
              <CommandItem key={task.id} value={task.title} onSelect={() => edit({ kind: 'task', id: task.id })}>
                <CheckSquare />
                <span className="truncate">{task.title}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading={L('项目', 'Projects')}>
            {data.projects.map((project) => (
              <CommandItem key={project.id} value={project.name} onSelect={() => edit({ kind: 'proj', id: project.id })}>
                <FolderKanban />
                <span className="truncate">{project.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading={L('灵感', 'Notes')}>
            {data.notes.map((note) => (
              <CommandItem key={note.id} value={note.text} onSelect={() => edit({ kind: 'note', id: note.id })}>
                <Lightbulb />
                <span className="truncate">{note.text}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

interface PomoFieldsProps {
  taskValue: string;
  locked: boolean;
  onTaskChange: (id: string) => void;
  tasks: WorkbenchState['tasks'];
  pomoMin: number;
  pomoBreak: number;
  setPrefs: (patch: Partial<Preferences>) => void;
  L: Localize;
}

function PomoFields({ taskValue, locked, onTaskChange, tasks, pomoMin, pomoBreak, setPrefs, L }: PomoFieldsProps) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel>{L('专注任务', 'Focus task')}</FieldLabel>
        <Choice
          label={L('专注任务', 'Focus task')}
          value={taskValue}
          disabled={locked}
          onChange={onTaskChange}
          options={[['', L('自由专注', 'Free focus')], ...tasks.filter(live).map((task) => [task.id, task.title] as [string, string])]}
        />
      </Field>
      <FieldGroup className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor="pomo-work">{L('专注（分钟）', 'Work (minutes)')}</FieldLabel>
          <Input
            id="pomo-work"
            type="number"
            min={1}
            max={180}
            value={pomoMin}
            disabled={locked}
            onChange={(event) => setPrefs({ pomoMin: Math.max(1, Math.min(180, Number(event.target.value) || 25)) })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pomo-break">{L('休息（分钟）', 'Break (minutes)')}</FieldLabel>
          <Input
            id="pomo-break"
            type="number"
            min={1}
            max={60}
            value={pomoBreak}
            disabled={locked}
            onChange={(event) => setPrefs({ pomoBreak: Math.max(1, Math.min(60, Number(event.target.value) || 5)) })}
          />
        </Field>
      </FieldGroup>
    </FieldGroup>
  );
}

interface PomoDialogProps extends ToggleProps {
  running: boolean;
  breakTime: boolean;
  time: string;
  clockTask: string;
  pomoTask: string;
  tasks: WorkbenchState['tasks'];
  pomoMin: number;
  pomoBreak: number;
  setPrefs: (patch: Partial<Preferences>) => void;
  setPomoTask: (id: string) => void;
  startPomo: (id: string) => void;
  stop: () => void;
}

export function PomoDialog(props: PomoDialogProps) {
  const { open, onOpenChange, L, running, breakTime, time, clockTask, pomoTask, startPomo, stop } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{L('番茄钟', 'Pomodoro timer')}</DialogTitle>
          <DialogDescription>
            {breakTime ? L('休息时间', 'Break time') : L('一次专注一件事', 'Focus on one thing at a time')}
          </DialogDescription>
        </DialogHeader>
        <p className="py-4 text-center text-5xl font-medium tabular-nums" role="timer" aria-label={L('剩余时间', 'Time remaining')}>
          {time}
        </p>
        <PomoFields
          taskValue={clockTask || pomoTask}
          locked={running}
          onTaskChange={props.setPomoTask}
          tasks={props.tasks}
          pomoMin={props.pomoMin}
          pomoBreak={props.pomoBreak}
          setPrefs={props.setPrefs}
          L={L}
        />
        <Button onClick={() => (running ? stop() : startPomo(pomoTask))}>
          {running ? L('停止', 'Stop') : L('开始专注', 'Start focus')}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function HelpDialog({ open, onOpenChange, L }: ToggleProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{L('快捷键', 'Keyboard shortcuts')}</DialogTitle>
          <DialogDescription>{L('更快地切换与记录', 'Navigate and capture quickly')}</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col gap-4">
          {[
            ['Ctrl / ⌘ K', L('搜索', 'Search')],
            ['Alt 1–6', L('切换页面', 'Switch page')],
            ['N', L('新建任务', 'New task')],
            ['Ctrl / ⌘ Z', L('撤销', 'Undo')],
            ['?', L('帮助', 'Help')],
          ].map(([key, action]) => (
            <div key={key} className="flex items-center justify-between">
              <dt>
                <Kbd>{key}</Kbd>
              </dt>
              <dd className="text-sm">{action}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
