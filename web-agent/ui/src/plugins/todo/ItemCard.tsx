import type { RunInfo } from '../../run-api';
import { runLabels } from '../../run-api';
import ItemActions from './ItemActions';
import { dueTone, priorityLabel, repeatLabel } from './todo-utils';
import { statuses, type Attempt, type Row } from './types';

function EntryDue({ item, tone }: { item: Row; tone: ReturnType<typeof dueTone> }) {
  return (
    <div className="todo-due" data-tone={tone}>
      {item.due ? <span className="todo-due-date">{item.due}</span> : <span className="todo-due-date todo-due-date--empty">未排期</span>}
      {item.dueTime && (
        <span className="todo-due-time">
          {item.dueTime} <span className="todo-due-zone">{item.timeZone}</span>
        </span>
      )}
      {tone === 'overdue' && <span className="todo-due-flag">逾期</span>}
      {tone === 'today' && <span className="todo-due-flag">今天</span>}
      {tone === 'upcoming' && <span className="todo-due-flag todo-due-flag--next">接下来</span>}
    </div>
  );
}

function EntryTags({ item, activeRun, attempt }: { item: Row; activeRun?: RunInfo; attempt?: Attempt }) {
  return (
    <div className="todo-entry-tags">
      <span className={`todo-tag todo-tag--${item.lifecycle}`}>{statuses[item.lifecycle]}</span>
      <span className={`todo-tag todo-tag--prio todo-tag--prio-${item.prio}`}>优先级 {priorityLabel(item.prio)}</span>
      {activeRun && (
        <span className="todo-run-tag" data-status={activeRun.status}>
          <span className="todo-run-dot" aria-hidden="true" />
          {runLabels[activeRun.status]}
        </span>
      )}
      {attempt?.run && !activeRun && <span className="todo-last-run">最近执行：{runLabels[attempt.run.status]}</span>}
    </div>
  );
}

function EntryMeta({ project, repeat, materialCount }: { project: string; repeat: string; materialCount: number }) {
  if (!project && !repeat && materialCount === 0) return null;
  return (
    <div className="todo-entry-meta">
      {project && <span className="todo-meta-chip">项目 · {project}</span>}
      {repeat && <span className="todo-meta-chip">重复 · {repeat}</span>}
      {materialCount > 0 && <span className="todo-meta-chip">资料 {materialCount}</span>}
    </div>
  );
}

export default function ItemCard({
  item,
  projects,
  busy,
  activeRun,
  onOpen,
  onEdit,
  onExecute,
  onPatch,
}: {
  item: Row;
  projects: { id: string; name: string }[];
  busy: boolean;
  activeRun?: RunInfo;
  onOpen: () => void;
  onEdit: () => void;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}) {
  const attempt = item.attempts[0];
  const tone = dueTone(item);
  const project = item.pid ? (projects.find((p) => p.id === item.pid)?.name ?? item.pid) : '';
  const repeat = repeatLabel(item.repeat);
  return (
    <article
      className="todo-entry"
      data-testid="personal-item"
      data-lifecycle={item.lifecycle}
      data-priority={item.prio}
      data-running={activeRun ? 'true' : 'false'}
      data-due-tone={tone}
    >
      <span className="todo-entry-mark" aria-hidden="true" />
      <EntryDue item={item} tone={tone} />
      <div className="todo-entry-body">
        <div className="todo-entry-head">
          <h3 className="todo-entry-title-wrap">
            <button type="button" className="todo-entry-title" onClick={onOpen}>
              {item.title}
            </button>
          </h3>
          <EntryTags item={item} activeRun={activeRun} attempt={attempt} />
        </div>
        {item.note.trim() && (
          <p className="todo-entry-note" title={item.note}>
            {item.note}
          </p>
        )}
        <EntryMeta project={project} repeat={repeat} materialCount={item.materials.length} />
        <ItemActions item={item} busy={busy} activeRun={activeRun} onEdit={onEdit} onExecute={onExecute} onPatch={onPatch} />
      </div>
    </article>
  );
}
