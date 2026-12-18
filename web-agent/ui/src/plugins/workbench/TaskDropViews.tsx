import type { ComponentProps } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { zhCN, enUS } from 'date-fns/locale';
import { Plus } from 'lucide-react';
import { day, live, type Task } from '../../../../plugins/workbench/model';
import { TaskRow } from './TaskRow';
import { NoItems, useWorkbench } from './shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Calendar, CalendarDayButton } from '@/components/ui/calendar';
import { cn } from '@/lib/utils';

export function DropColumn({ id, title, tasks }: { id: string; title: string; tasks: Task[] }) {
  const drop = useDroppable({ id });
  return (
    <section ref={drop.setNodeRef} data-drop-id={id} className={cn('wb-drop-column', drop.isOver && 'is-over')}>
      <header className="wb-drop-head">
        <h3>{title}</h3>
        <Badge variant="secondary">{tasks.length}</Badge>
      </header>
      <div className="wb-drop-body">
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} draggable />
        ))}
        {!tasks.length && <NoItems />}
      </div>
    </section>
  );
}

function DropDay(props: ComponentProps<typeof CalendarDayButton>) {
  const drop = useDroppable({ id: 'date:' + day(props.day.date) });
  const { data, english } = useWorkbench();
  const count = data.tasks.filter((task) => live(task) && task.due === day(props.day.date)).length;
  const baseLabel = props['aria-label'];
  const label =
    count > 0
      ? `${baseLabel ?? day(props.day.date)}${english ? `, ${count} ${count === 1 ? 'task' : 'tasks'}` : `，${count} 项任务`}`
      : baseLabel;
  return (
    <div ref={drop.setNodeRef} className={cn('wb-cal-day', drop.isOver && 'is-over')}>
      <CalendarDayButton {...props} aria-label={label}>
        {props.day.date.getDate()}
      </CalendarDayButton>
      {count > 0 && (
        <span className="wb-cal-count" aria-hidden>
          {count} ·
        </span>
      )}
    </div>
  );
}

export function TaskTimeline({ active }: { active: Task[] }) {
  const { L } = useWorkbench();
  if (!active.length)
    return (
      <div className="wb-panel wb-empty-panel">
        <NoItems />
      </div>
    );
  const dates = [...new Set(active.map((task) => task.start || task.due || ''))].sort((a, b) => (a || '9').localeCompare(b || '9'));
  return (
    <div className="wb-timeline">
      {dates.map((date) => (
        <section className="wb-panel wb-timeline-day" key={date}>
          <header className="wb-timeline-head">
            <span className="wb-timeline-pin" aria-hidden />
            <div className="wb-panel-head-copy">
              <h3 className="wb-panel-title wb-mono">{date || L('尚未安排', 'Unscheduled')}</h3>
              <p className="wb-panel-desc">{L('开始与截止日期', 'Start and due dates')}</p>
            </div>
            <Badge variant="secondary">{active.filter((task) => (task.start || task.due || '') === date).length}</Badge>
          </header>
          <div className="wb-panel-body wb-panel-body-list">
            <div className="wb-task-list">
              {active
                .filter((task) => (task.start || task.due || '') === date)
                .map((task) => (
                  <TaskRow key={task.id} task={task} />
                ))}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}

export function TaskMonth({
  active,
  selectedDay,
  setSelectedDay,
}: {
  active: Task[];
  selectedDay?: Date;
  setSelectedDay: (day?: Date) => void;
}) {
  const { L, english, edit } = useWorkbench();
  const dayTasks = active.filter(
    (task) =>
      selectedDay && (task.due === day(selectedDay) || (!!task.start && task.start <= day(selectedDay) && task.due >= day(selectedDay))),
  );
  return (
    <div className="wb-month-grid">
      <section className="wb-panel wb-calendar-panel">
        <div className="wb-panel-body">
          <Calendar
            mode="single"
            selected={selectedDay}
            onSelect={setSelectedDay}
            locale={english ? enUS : zhCN}
            components={{ DayButton: DropDay }}
            className="wb-calendar w-full [--cell-size:--spacing(9)]"
          />
        </div>
      </section>
      <section className="wb-panel wb-day-panel">
        <header className="wb-panel-head">
          <div className="wb-panel-head-copy">
            <h3 className="wb-panel-title wb-mono">{selectedDay ? day(selectedDay) : L('选择日期', 'Select a date')}</h3>
            <p className="wb-panel-desc">{L('将任务拖到日期，调整截止日。', 'Drag tasks onto a day to reschedule.')}</p>
          </div>
          <Badge variant="secondary">{dayTasks.length}</Badge>
        </header>
        <div className="wb-panel-body wb-day-body">
          {!!dayTasks.length && (
            <div className="wb-task-list">
              {dayTasks.map((task) => (
                <TaskRow key={task.id} task={task} draggable />
              ))}
            </div>
          )}
          <Button variant="outline" className="wb-day-new" onClick={() => edit({ kind: 'task' })}>
            <Plus data-icon="inline-start" aria-hidden />
            {L('新建任务', 'New task')}
          </Button>
        </div>
      </section>
    </div>
  );
}
