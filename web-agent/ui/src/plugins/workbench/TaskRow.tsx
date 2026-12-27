import { useRef, useState } from 'react';
import { m } from 'motion/react';
import { DURATION, EASE_SNAPPY, SPRING_SETTLE } from '../../motion/tokens';
import { useJustDone } from './useJustDone';
import { useDraggable } from '@dnd-kit/core';
import { ChevronDown, GripVertical, Pencil, Timer, Trash2 } from 'lucide-react';
import { day, live, shift, type Project, type Task } from '../../../../plugins/workbench/model';
import { liveBlockers } from '../../../../plugins/workbench/dependencies';
import { TaskCheck } from './TaskCheck';
import type { Localize } from './shared';
import { useWorkbench } from './shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface RowProps {
  task: Task;
  draggable?: boolean;
  selected?: boolean;
  select?: (checked: boolean) => void;
  fresh?: boolean;
}

const repeatLabel = (repeat: string, L: Localize) =>
  (
    ({
      daily: L('每天', 'Daily'),
      weekdays: L('工作日', 'Weekdays'),
      weekly: L('每周', 'Weekly'),
      monthly: L('每月', 'Monthly'),
    }) as Record<string, string>
  )[repeat] || repeat;

function TaskStatusFacts({ task, L, blockers }: { task: Task; L: Localize; blockers: Task[] }) {
  const status =
    task.status === 'doing' ? L('进行中', 'In progress') : task.status === 'wait' ? L('等待中', 'Waiting') : L('已取消', 'Cancelled');
  return (
    <>
      {!task.done && blockers.length > 0 && (
        <Badge variant="secondary" data-testid="workbench-blocked-badge" title={blockers.map((item) => item.title).join(' · ')}>
          {L(`阻塞 · 等 ${blockers.length}`, `Blocked · ${blockers.length}`)}
        </Badge>
      )}
      {task.status !== 'todo' && !task.done && <Badge variant="secondary">{status}</Badge>}
      {task.repeat && <Badge variant="outline">{repeatLabel(task.repeat, L)}</Badge>}
      {(task.est > 0 || task.pomo > 0) && (
        <Badge variant="outline" className="wb-pomo-badge">
          {L('番茄', 'Pomo')} {task.pomo}
          {task.est ? '/' + task.est : ''}
        </Badge>
      )}
      {task.rolls > 0 && (
        <Badge variant="outline">
          {L('顺延', 'Carried')} {task.rolls}
        </Badge>
      )}
    </>
  );
}

function TaskFacts({ task, project, L, blockers }: { task: Task; project?: Project; L: Localize; blockers: Task[] }) {
  const overdue = live(task) && !!task.due && task.due < day();
  return (
    <>
      <Badge variant={live(task) && task.prio === 1 ? 'destructive' : 'outline'} className="wb-prio-badge" data-prio={task.prio}>
        P{task.prio}
      </Badge>
      {task.due && (
        <Badge variant={overdue ? 'destructive' : 'secondary'} className="wb-due-badge">
          {task.start ? task.start + ' → ' : ''}
          {task.due}
        </Badge>
      )}
      {project && (
        <Badge variant="outline" className="wb-project-badge">
          {project.name}
        </Badge>
      )}
      <TaskStatusFacts task={task} L={L} blockers={blockers} />
    </>
  );
}

function TaskExtras({ task, L }: { task: Task; L: Localize }) {
  const link = task.link;
  const href = ['http://', 'https://', 'mailto:'].some((prefix) => link.toLowerCase().startsWith(prefix)) ? link : 'https://' + link;
  return (
    <>
      {task.tags.map((tag) => (
        <Badge key={tag} variant="secondary" className="wb-hash-badge">
          #{tag}
        </Badge>
      ))}
      {!!task.subs.length && (
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" className="wb-task-subtoggle">
            {task.subs.filter((sub) => sub.d).length}/{task.subs.length}
            <ChevronDown data-icon="inline-end" aria-hidden />
          </Button>
        </CollapsibleTrigger>
      )}
      {link && (
        <Button asChild variant="link" size="xs" className="wb-task-link">
          <a href={href} target="_blank" rel="noreferrer">
            {L('链接', 'Link')}
          </a>
        </Button>
      )}
    </>
  );
}

function TaskActions({
  task,
  L,
  onFocus,
  onRename,
  onTomorrow,
  onDelete,
}: {
  task: Task;
  L: Localize;
  onFocus: () => void;
  onRename: () => void;
  onTomorrow: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="wb-task-actions">
      {!task.done && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="wb-task-action"
          aria-label={`${L('开始专注', 'Focus on')} ${task.title}`}
          onClick={onFocus}
        >
          <Timer aria-hidden />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="wb-task-action"
        aria-label={`${L('行内编辑', 'Rename')} ${task.title}`}
        onClick={onRename}
      >
        <Pencil aria-hidden />
      </Button>
      {live(task) && (
        <Button variant="ghost" size="xs" className="wb-task-tomorrow" onClick={onTomorrow}>
          +1{L('天', 'd')}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="wb-task-action wb-task-delete"
        aria-label={`${L('删除', 'Delete')} ${task.title}`}
        onClick={onDelete}
      >
        <Trash2 aria-hidden />
      </Button>
    </div>
  );
}

function TaskSubtasks({ task, onToggle }: { task: Task; onToggle: (index: number, checked: boolean) => void }) {
  return (
    <CollapsibleContent className="wb-task-subs">
      {task.subs.map((sub, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 子任务复用同一字段组，位置即身份
        <div className="wb-task-subrow" key={index}>
          <Checkbox checked={sub.d} aria-label={sub.t} onCheckedChange={(checked) => onToggle(index, !!checked)} />
          <span className={cn(sub.d && 'line-through opacity-60')}>{sub.t}</span>
        </div>
      ))}
    </CollapsibleContent>
  );
}

interface TitleProps {
  task: Task;
  renaming: boolean;
  title: string;
  canceled: { current: boolean };
  L: Localize;
  onTitle: (value: string) => void;
  onBlur: () => void;
  onOpen: () => void;
}

function TaskEditorTitle({ task, renaming, title, canceled, L, onTitle, onBlur, onOpen }: TitleProps) {
  if (!renaming)
    return (
      <Button variant="ghost" className="wb-task-title" onClick={onOpen}>
        {task.title}
      </Button>
    );
  return (
    <Input
      autoFocus
      className="wb-task-rename"
      aria-label={L('任务标题', 'Task title')}
      value={title}
      onChange={(event) => onTitle(event.target.value)}
      onBlur={onBlur}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          canceled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function commitRename(store: ReturnType<typeof useWorkbench>['store'], task: Task, title: string, cancelled: boolean) {
  if (!cancelled && title.trim() && title.trim() !== task.title)
    store.commit((draft) => {
      const item = draft.tasks.find((x) => x.id === task.id);
      if (item) {
        item.title = title.trim();
        item.updatedAt = Date.now();
        item._s = false;
      }
    });
}

function moveTaskTomorrow(store: ReturnType<typeof useWorkbench>['store'], taskId: string) {
  store.commit((draft) => {
    const item = draft.tasks.find((x) => x.id === taskId);
    if (item) {
      item.due = shift(item.due && item.due > day() ? item.due : day(), 1);
      item.updatedAt = Date.now();
    }
  });
}

function toggleSubtask(store: ReturnType<typeof useWorkbench>['store'], taskId: string, index: number, checked: boolean) {
  store.commit((draft) => {
    const item = draft.tasks.find((x) => x.id === taskId);
    if (item) {
      item.subs[index].d = checked;
      item.updatedAt = Date.now();
    }
  });
}

function useTaskRow(task: Task, draggable: boolean) {
  const context = useWorkbench();
  const drag = useDraggable({ id: task.id, disabled: !draggable });
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(task.title);
  const canceled = useRef(false);
  const endRename = () => {
    commitRename(context.store, task, title, canceled.current);
    canceled.current = false;
    setRenaming(false);
  };
  const startRename = () => {
    setTitle(task.title);
    setRenaming(true);
  };
  return { ...context, drag, renaming, title, setTitle, canceled, endRename, startRename };
}

interface BodyProps {
  task: Task;
  project?: Project;
  blockers: Task[];
  renaming: boolean;
  title: string;
  canceled: { current: boolean };
  setTitle: (value: string) => void;
  endRename: () => void;
  startRename: () => void;
}

function TaskRowBody({ task, project, blockers, renaming, title, canceled, setTitle, endRename, startRename }: BodyProps) {
  const { store, L, edit, remove, startPomo } = useWorkbench();
  return (
    <div className="wb-task-body">
      <div className="wb-task-heading">
        <TaskEditorTitle
          task={task}
          renaming={renaming}
          title={title}
          canceled={canceled}
          L={L}
          onTitle={setTitle}
          onBlur={endRename}
          onOpen={() => edit({ kind: 'task', id: task.id })}
        />
        <TaskActions
          task={task}
          L={L}
          onFocus={() => startPomo(task.id)}
          onRename={startRename}
          onTomorrow={() => moveTaskTomorrow(store, task.id)}
          onDelete={() => remove('task', [task.id])}
        />
      </div>
      <div className="wb-task-meta">
        <TaskFacts task={task} project={project} blockers={blockers} L={L} />
        <TaskExtras task={task} L={L} />
      </div>
      {task.note && <p className="wb-task-note">{task.note}</p>}
    </div>
  );
}

export function TaskRow({ task, draggable = false, selected, select, fresh = false }: RowProps) {
  const { data, store, L, drag, renaming, title, setTitle, canceled, endRename, startRename } = useTaskRow(task, draggable);
  const project = data.projects.find((p) => p.id === task.pid);
  const blockers = liveBlockers(task, data.tasks);
  const blocked = !task.done && blockers.length > 0;
  const justDone = useJustDone(task.done);
  return (
    <Collapsible asChild ref={drag.setNodeRef}>
      <m.div
        data-testid="workbench-task"
        data-task-id={task.id}
        data-done={task.done}
        data-prio={task.prio}
        data-status={task.status}
        data-blocked={blocked ? 'true' : 'false'}
        data-just-done={justDone ? 'true' : 'false'}
        data-motion="task-row"
        className={cn('wb-task', drag.isDragging && 'is-dragging')}
        layout="position"
        initial={fresh ? { opacity: 0, y: -4 } : false}
        animate={{ opacity: 1, y: 0, transition: SPRING_SETTLE }}
        exit={{ opacity: 0, y: -4, transition: { duration: DURATION.fast, ease: EASE_SNAPPY } }}
      >
        <div className="wb-task-row">
          {draggable && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`${L('拖动', 'Drag')} ${task.title}`}
              className="wb-task-grip touch-none"
              {...drag.attributes}
              {...drag.listeners}
            >
              <GripVertical aria-hidden />
            </Button>
          )}
          <TaskCheck task={task} tasks={data.tasks} selected={selected} select={select} />
          <TaskRowBody
            task={task}
            project={project}
            blockers={blockers}
            renaming={renaming}
            title={title}
            canceled={canceled}
            setTitle={setTitle}
            endRename={endRename}
            startRename={startRename}
          />
        </div>
        {!!task.subs.length && <TaskSubtasks task={task} onToggle={(index, checked) => toggleSubtask(store, task.id, index, checked)} />}
      </m.div>
    </Collapsible>
  );
}
