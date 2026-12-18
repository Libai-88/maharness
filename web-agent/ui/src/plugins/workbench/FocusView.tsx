import { ArrowRight, Lightbulb, Plus, X } from 'lucide-react';
import { day, live, todayTask, type Project, type Task } from '../../../../plugins/workbench/model';
import type { Preferences } from './Tasks';
import { TaskRow } from './TaskRow';
import { NoItems, useWorkbench } from './shared';
import { focusSummary } from './workbench-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

interface FocusProps {
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
}

interface GaugeProps {
  L: (zh: string, en: string) => string;
  items: [string, number][];
}

function FocusGauges({ L, items }: GaugeProps) {
  const tones = ['moss', 'danger', 'slate', 'amber'];
  const nos = ['01', '02', '03', '04'];
  return (
    <dl className="wb-readout-strip wb-focus-gauges" aria-label={L('今日读数', 'Today at a glance')}>
      {items.map(([label, value], index) => (
        <div className="wb-readout" data-tone={tones[index]} key={label}>
          <dt className="wb-readout-top">
            <span className="wb-readout-no" aria-hidden>
              {nos[index]}
            </span>
            {label}
          </dt>
          <dd className="wb-readout-value">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function FocusNudge({ remaining, estimated, onHide }: { remaining: number; estimated: number; onHide: () => void }) {
  const { L } = useWorkbench();
  return (
    <aside className="wb-nudge">
      <span className="wb-nudge-icon" aria-hidden>
        <Lightbulb />
      </span>
      <div className="wb-nudge-copy">
        <p className="wb-nudge-title">{L('给今天留一点余地', 'Leave some room today')}</p>
        <p className="wb-nudge-desc">
          {L(
            `今天有 ${remaining} 项待办，预计还需 ${estimated} 个番茄。可以将低优先级任务顺延。`,
            `${remaining} tasks today, with ${estimated} estimated pomodoros remaining. Consider rescheduling lower priorities.`,
          )}
        </p>
      </div>
      <Button variant="ghost" size="icon-sm" className="wb-nudge-close" aria-label={L('隐藏提醒', 'Dismiss')} onClick={onHide}>
        <X aria-hidden />
      </Button>
    </aside>
  );
}

function OverduePanel({ tasks }: { tasks: Task[] }) {
  const { L } = useWorkbench();
  if (!tasks.length) return null;
  return (
    <section className="wb-panel wb-overdue-panel" data-overdue>
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              A
            </span>{' '}
            {L('逾期', 'Overdue')}
          </h3>
          <p className="wb-panel-desc">{L('完成，或重新安排一个日期。', 'Complete these or choose a new date.')}</p>
        </div>
        <Badge variant="destructive">{tasks.length}</Badge>
      </header>
      <div className="wb-panel-body wb-panel-body-list">
        <div className="wb-task-list">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </div>
      </div>
    </section>
  );
}

function TodayPanel({ today, todayList, overdue }: { today: string; todayList: Task[]; overdue: Task[] }) {
  const { L, edit } = useWorkbench();
  const rest = todayList.filter((task) => !overdue.some((item) => item.id === task.id));
  return (
    <section className="wb-panel wb-today-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              B
            </span>{' '}
            {L('今天要处理的', 'Today’s focus')}
          </h3>
          <p className="wb-panel-desc wb-mono">{today}</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => edit({ kind: 'task' })}>
          <Plus data-icon="inline-start" aria-hidden />
          {L('新建', 'New')}
        </Button>
      </header>
      <div className="wb-panel-body wb-panel-body-list">
        {!!rest.length && (
          <div className="wb-task-list">
            {rest.map((task) => (
              <TaskRow key={task.id} task={task} />
            ))}
          </div>
        )}
        {!todayList.length && <NoItems />}
      </div>
    </section>
  );
}

function DailyLinePanel({ today }: { today: string }) {
  const { data, store, L } = useWorkbench();
  return (
    <section className="wb-panel wb-diary-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              C
            </span>{' '}
            {L('每日一记', 'Daily line')}
          </h3>
          <p className="wb-panel-desc wb-mono">{today}</p>
        </div>
      </header>
      <div className="wb-panel-body">
        <label htmlFor="workbench-diary" className="sr-only">
          {L('每日一记', 'Daily line')}
        </label>
        <Textarea
          id="workbench-diary"
          className="wb-diary-input"
          rows={5}
          value={data.diary[today] || ''}
          placeholder={L('今天最值得记住的一件事…', 'One thing worth remembering today…')}
          onChange={(event) =>
            store.commit((draft) => {
              draft.diary[today] = event.target.value;
              draft.diaryTs[today] = Date.now();
            }, false)
          }
        />
      </div>
    </section>
  );
}

function BlockedPanel({ blocked }: { blocked: Project[] }) {
  const { L, edit } = useWorkbench();
  return (
    <section className="wb-panel wb-blocked-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              D
            </span>{' '}
            {L('受阻项目', 'Blocked projects')}
          </h3>
          <p className="wb-panel-desc">{L('卡点与下一步', 'Blockers and next steps')}</p>
        </div>
        {!!blocked.length && <Badge variant="destructive">{blocked.length}</Badge>}
      </header>
      <div className="wb-panel-body wb-blocked-body">
        {blocked.map((project) => (
          <article className="wb-blocked-item" key={project.id}>
            <p className="wb-blocked-title">
              <Button variant="link" className="h-auto justify-start p-0 text-left" onClick={() => edit({ kind: 'proj', id: project.id })}>
                {project.name}
              </Button>
            </p>
            <p className="wb-blocked-why">{project.blocker}</p>
            {project.next && (
              <p className="wb-blocked-next">
                <ArrowRight aria-hidden />
                <span>
                  {L('下一步：', 'Next: ')}
                  {project.next}
                </span>
              </p>
            )}
          </article>
        ))}
        {!blocked.length && <p className="wb-blocked-empty">{L('暂无受阻项目', 'No blocked projects')}</p>}
      </div>
    </section>
  );
}

export function Focus({ prefs, setPrefs }: FocusProps) {
  const { data, L } = useWorkbench();
  const today = day();
  const summary = focusSummary(data, today);
  const overdue = data.tasks
    .filter((task) => live(task) && !!task.due && task.due < today)
    .sort((a, b) => a.due.localeCompare(b.due) || a.prio - b.prio);
  const todayList = data.tasks.filter((task) => todayTask(task, today)).sort((a, b) => Number(a.done) - Number(b.done) || a.prio - b.prio);
  const blocked = data.projects.filter((project) => project.status === 'blocked');
  const brief =
    summary.remaining > 0
      ? L(
          `还剩 ${summary.remaining} 件 · 预计 ${summary.estimatedPomos} 个番茄`,
          `${summary.remaining} to go · ${summary.estimatedPomos} pomodoros estimated`,
        )
      : L('今天没有未完成的待办', 'Nothing left on today’s list');
  return (
    <div className="wb-focus">
      <div className="wb-focus-top">
        <FocusGauges
          L={L}
          items={[
            [L('今日待办', 'To do today'), summary.remaining],
            [L('逾期待办', 'Overdue'), summary.overdue],
            [L('今日完成', 'Completed today'), summary.done],
            [L('专注番茄', 'Pomodoros today'), summary.pomosToday],
          ]}
        />
        <p className="wb-focus-brief">{brief}</p>
      </div>
      {!prefs.nudgeHidden && (summary.remaining > 6 || summary.estimatedPomos > 12) && (
        <FocusNudge remaining={summary.remaining} estimated={summary.estimatedPomos} onHide={() => setPrefs({ nudgeHidden: true })} />
      )}
      <div className="wb-focus-grid">
        <div className="wb-focus-main">
          <OverduePanel tasks={overdue} />
          <TodayPanel today={today} todayList={todayList} overdue={overdue} />
        </div>
        <aside className="wb-focus-side">
          <DailyLinePanel today={today} />
          <BlockedPanel blocked={blocked} />
        </aside>
      </div>
    </div>
  );
}
