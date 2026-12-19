import { useEffect, useRef, useState } from 'react';
import { m, useReducedMotion } from 'motion/react';
import { DURATION, EASE_SNAPPY, SPRING_SETTLE } from '../../motion/tokens';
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

function EntryDoneCheck() {
  return (
    <m.span
      className="todo-entry-check"
      data-motion="todo-check"
      aria-hidden="true"
      initial={{ opacity: 1 }}
      animate={{ opacity: 0 }}
      transition={{ delay: 0.46, duration: DURATION.base }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
        <m.path
          d="M3.5 8.4 6.6 11.2 12.4 4.8"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: DURATION.peek, ease: EASE_SNAPPY }}
        />
      </svg>
    </m.span>
  );
}

function useDoneCue(onPatch: (change: Record<string, unknown>) => void, cue: boolean) {
  const [justDone, setJustDone] = useState(false);
  const timer = useRef(0);
  const patchTimer = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(patchTimer.current);
    },
    [],
  );
  const patchWithDoneCue = (change: Record<string, unknown>) => {
    if (change.lifecycle === 'done') {
      setJustDone(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setJustDone(false), 720);
      if (cue) {
        // 先让对勾徽标露一拍，再提交完成并触发列表退场，避免本地接口过快把徽标一起带走。
        window.clearTimeout(patchTimer.current);
        patchTimer.current = window.setTimeout(() => onPatch(change), 300);
        return;
      }
    }
    onPatch(change);
  };
  return { justDone, patchWithDoneCue };
}

interface BodyProps {
  item: Row;
  busy: boolean;
  activeRun?: RunInfo;
  attempt?: Attempt;
  project: string;
  repeat: string;
  onOpen: () => void;
  onEdit: () => void;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}

function EntryBody({ item, busy, activeRun, attempt, project, repeat, onOpen, onEdit, onExecute, onPatch }: BodyProps) {
  return (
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
  );
}

interface ItemCardProps {
  item: Row;
  projects: { id: string; name: string }[];
  busy: boolean;
  activeRun?: RunInfo;
  onOpen: () => void;
  onEdit: () => void;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}

export default function ItemCard({ item, projects, busy, activeRun, onOpen, onEdit, onExecute, onPatch }: ItemCardProps) {
  const attempt = item.attempts[0];
  const tone = dueTone(item);
  const project = item.pid ? (projects.find((p) => p.id === item.pid)?.name ?? item.pid) : '';
  const repeat = repeatLabel(item.repeat);
  const reduceMotion = useReducedMotion();
  const { justDone, patchWithDoneCue } = useDoneCue(onPatch, !reduceMotion);
  return (
    <m.article
      className="todo-entry"
      data-testid="personal-item"
      data-lifecycle={item.lifecycle}
      data-priority={item.prio}
      data-running={activeRun ? 'true' : 'false'}
      data-due-tone={tone}
      data-just-done={justDone ? 'true' : 'false'}
      data-motion="todo-row"
      layout="position"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0, transition: SPRING_SETTLE }}
      exit={{
        opacity: 0,
        height: 0,
        paddingTop: 0,
        paddingBottom: 0,
        borderBottomWidth: 0,
        overflow: 'hidden',
        transition: { duration: DURATION.peek, ease: EASE_SNAPPY },
      }}
    >
      <span className="todo-entry-mark" aria-hidden="true" />
      {justDone && !reduceMotion && <EntryDoneCheck />}
      <EntryDue item={item} tone={tone} />
      <EntryBody
        item={item}
        busy={busy}
        activeRun={activeRun}
        attempt={attempt}
        project={project}
        repeat={repeat}
        onOpen={onOpen}
        onEdit={onEdit}
        onExecute={onExecute}
        onPatch={patchWithDoneCue}
      />
    </m.article>
  );
}
