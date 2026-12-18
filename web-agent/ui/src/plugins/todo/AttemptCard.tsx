import { runLabels } from '../../run-api';
import { Button } from '@/components/ui/button';
import type { Attempt } from './types';

export default function AttemptCard({
  attempt,
  revision,
  busy,
  onResume,
  onNewAttempt,
  onCancel,
}: {
  attempt: Attempt;
  revision: number;
  busy: boolean;
  onResume: () => void;
  onNewAttempt: () => void;
  onCancel: () => void;
}) {
  const text = attempt.run?.error ?? attempt.run?.answer;
  const active = !!attempt.run && ['queued', 'running', 'waiting_approval'].includes(attempt.run.status);
  return (
    <article className="todo-attempt" data-status={attempt.run?.status ?? 'unavailable'}>
      <div className="todo-attempt-head">
        <h3 className="todo-attempt-title">执行版本 {attempt.itemRevision}</h3>
        <div className="todo-attempt-tags">
          <span className="todo-tag todo-tag--todo">{attempt.run ? runLabels[attempt.run.status] : '运行记录不可用'}</span>
          {attempt.itemRevision !== revision && <span className="todo-tag todo-tag--review">事项已更新</span>}
        </div>
      </div>
      {text && <p className="todo-attempt-text">{text}</p>}
      {(attempt.run?.status === 'interrupted' || active) && (
        <div className="todo-attempt-actions">
          {attempt.run?.status === 'interrupted' && (
            <>
              <Button size="sm" className="todo-action todo-action--primary" disabled={busy} onClick={onResume}>
                继续任务
              </Button>
              <Button size="sm" variant="outline" className="todo-action todo-action--edit" disabled={busy} onClick={onNewAttempt}>
                另起执行
              </Button>
            </>
          )}
          {active && (
            <Button size="sm" variant="outline" className="todo-action todo-action--edit" disabled={busy} onClick={onCancel}>
              停止
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
