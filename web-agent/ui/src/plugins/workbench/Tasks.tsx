import { useState, type ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { useFreshKeys } from '../../motion/useFreshKeys';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { day, live, type Task } from '../../../../plugins/workbench/model';
import { DropColumn, TaskMonth, TaskTimeline } from './TaskDropViews';
import { TaskRow } from './TaskRow';
import { BatchDock } from './TaskBatch';
import { QuickAdd, TaskFilterNote, TaskFilters, TaskFilterTabs, TaskViewBar } from './TaskControls';
import { NoItems, useWorkbench } from './shared';
import { matchesTaskFilter, type TaskFilter, taskFilterCounts } from './workbench-utils';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface Preferences {
  taskView: string;
  boardGroup: string;
  navCollapsed: boolean;
  qaOpen: boolean;
  pomoMin: number;
  pomoBreak: number;
  nudgeHidden: boolean;
  taskSort: string;
  [key: string]: unknown;
}

export default function Tasks({ prefs, setPrefs }: { prefs: Preferences; setPrefs: (patch: Partial<Preferences>) => void }) {
  const { data, store, L, english, remove } = useWorkbench();
  const freshTaskIds = useFreshKeys(data.tasks.map((task) => task.id));
  const [filter, setFilter] = useState<TaskFilter>('today');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('all');
  const [tag, setTag] = useState('all');
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [batchDate, setBatchDate] = useState('');
  const [selectedDay, setSelectedDay] = useState<Date | undefined>(new Date());
  const [dragging, setDragging] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 7 } }), useSensor(KeyboardSensor));
  const today = day();
  const keyword = query.trim().toLowerCase();
  const scope = data.tasks.filter(
    (task) =>
      (project === 'all' || (project === 'none' ? !task.pid : task.pid === project)) &&
      (tag === 'all' || task.tags.includes(tag)) &&
      (!keyword ||
        `${task.title} ${task.note} ${task.link} ${task.tags.join(' ')} ${task.subs.map((sub) => sub.t).join(' ')} ${data.projects.find((p) => p.id === task.pid)?.name || ''}`
          .toLowerCase()
          .includes(keyword)),
  );
  const order = (left: Task, right: Task) => {
    if (prefs.taskSort === 'new') return right.createdAt - left.createdAt;
    if (prefs.taskSort === 'title') return left.title.localeCompare(right.title, english ? 'en' : 'zh');
    if (prefs.taskSort === 'due') return (left.due || '9').localeCompare(right.due || '9') || left.prio - right.prio;
    return Number(left.done) - Number(right.done) || left.prio - right.prio || (left.due || '9').localeCompare(right.due || '9');
  };
  const list = scope
    .filter((task) => matchesTaskFilter(task, filter, today))
    .sort(prefs.taskSort === 'def' && filter === 'done' ? (a, b) => (b.doneAt || 0) - (a.doneAt || 0) : order);
  const active = scope.filter(live).sort(order);
  const visible = prefs.taskView === 'list' ? list : active;
  const ids = selected.filter((id) => data.tasks.some((task) => task.id === id));
  const updateBatch = (patch: Partial<Task>) =>
    store.commit((draft) =>
      draft.tasks.forEach((task) => {
        if (ids.includes(task.id)) Object.assign(task, patch, { updatedAt: Date.now(), _s: false });
      }),
    );
  const groups: [string, string, Task[]][] =
    prefs.taskView === 'matrix' || prefs.boardGroup === 'prio'
      ? [1, 2, 3, 4].map((prio, index) => [
          `prio:${prio}`,
          [
            L('P1 紧急且重要', 'P1 Urgent and important'),
            L('P2 重要不紧急', 'P2 Important, not urgent'),
            L('P3 紧急不重要', 'P3 Urgent, not important'),
            L('P4 一般', 'P4 Low priority'),
          ][index],
          active.filter((task) => task.prio === prio),
        ])
      : prefs.boardGroup === 'proj'
        ? [
            ['proj:', L('未关联', 'Unlinked'), active.filter((task) => !task.pid)],
            ...data.projects.map((p) => [`proj:${p.id}`, p.name, active.filter((task) => task.pid === p.id)] as [string, string, Task[]]),
          ]
        : [
            ['tag:', L('无标签', 'Untagged'), active.filter((task) => !task.tags.length)],
            ...[...new Set(active.flatMap((task) => task.tags))].map(
              (label) => [`tag:${label}`, label, active.filter((task) => task.tags.includes(label))] as [string, string, Task[]],
            ),
          ];
  const drop = ({ active: source, over }: DragEndEvent) => {
    setDragging(null);
    if (!over) return;
    const [kind, ...values] = String(over.id).split(':');
    const value = values.join(':');
    store.commit((draft) => {
      const task = draft.tasks.find((item) => item.id === source.id);
      if (!task) return;
      if (kind === 'prio') task.prio = Number(value);
      else if (kind === 'proj') task.pid = value;
      else if (kind === 'tag') task.tags = value ? [...new Set([...task.tags, value])] : [];
      else if (kind === 'date') task.due = value;
      else return;
      task.updatedAt = Date.now();
      task._s = false;
    });
  };
  let content: ReactNode;
  if (prefs.taskView === 'board' || prefs.taskView === 'matrix')
    content = (
      <div className={cn('wb-drop-grid', prefs.taskView === 'matrix' && 'is-matrix')}>
        {groups.map(([id, title, tasks]) => (
          <DropColumn key={id} id={id} title={title} tasks={tasks} />
        ))}
      </div>
    );
  else if (prefs.taskView === 'timeline') content = <TaskTimeline active={active} />;
  else if (prefs.taskView === 'month') content = <TaskMonth active={active} selectedDay={selectedDay} setSelectedDay={setSelectedDay} />;
  else if (list.length)
    content = (
      <div className="wb-task-list wb-list-panel">
        <AnimatePresence initial={false}>
          {list.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              fresh={freshTaskIds.has(task.id)}
              select={
                batch
                  ? (checked) =>
                      setSelected((current) => (checked ? [...new Set([...current, task.id])] : current.filter((id) => id !== task.id)))
                  : undefined
              }
              selected={ids.includes(task.id)}
            />
          ))}
        </AnimatePresence>
      </div>
    );
  else
    content = (
      <div className="wb-panel wb-empty-panel">
        <NoItems />
      </div>
    );
  const dragged = dragging ? data.tasks.find((task) => task.id === dragging) : undefined;
  const counts = taskFilterCounts(scope, today);
  return (
    <div className="wb-tasks">
      <QuickAdd onAdded={() => setFilter('all')} />
      <TaskViewBar prefs={prefs} setPrefs={setPrefs} batch={batch} setBatch={setBatch} setSelected={setSelected} />
      <TaskFilters
        prefs={prefs}
        setPrefs={setPrefs}
        query={query}
        setQuery={setQuery}
        project={project}
        setProject={setProject}
        tag={tag}
        setTag={setTag}
      />
      {prefs.taskView === 'list' && <TaskFilterTabs filter={filter} onChange={setFilter} counts={counts} />}
      {(project !== 'all' || tag !== 'all' || query) && (
        <TaskFilterNote
          visibleCount={visible.length}
          onClear={() => {
            setProject('all');
            setTag('all');
            setQuery('');
          }}
        />
      )}
      {batch && (
        <BatchDock
          ids={ids}
          list={list}
          batchDate={batchDate}
          setBatchDate={setBatchDate}
          updateBatch={updateBatch}
          setSelected={setSelected}
        />
      )}
      <DndContext
        sensors={sensors}
        onDragStart={(event) => setDragging(String(event.active.id))}
        onDragEnd={drop}
        onDragCancel={() => setDragging(null)}
      >
        {content}
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className="wb-drag-preview" data-prio={dragged.prio}>
              <span className="wb-drag-mark" aria-hidden />
              <span>{dragged.title}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {filter === 'done' && prefs.taskView === 'list' && !!list.length && (
        <Button
          variant="outline"
          className="wb-clear-done"
          onClick={() =>
            remove(
              'task',
              list.map((task) => task.id),
            )
          }
        >
          {L('清理已完成', 'Clear completed')}
        </Button>
      )}
    </div>
  );
}
