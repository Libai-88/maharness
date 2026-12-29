import { m } from 'motion/react';
import { SPRING_SETTLE } from '../../motion/tokens';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import Markdown from '../MarkdownLazy';
import RunFiles from '../RunFiles';
import { RunMeta } from '../RunControls';
import { activeRun, runLabels, runsApi, type RunInfo } from '../../run-api';
import type { Material } from '../../material-api';
import type { LedgerItem } from './useRunsView';

/** 运行记录的答复按 Markdown 渲染并截断，避免长答复撑开凭单。 */
function RunAnswer({ text }: { text: string }) {
  return (
    <div className="runs-answer">
      <p className="runs-section-kicker" aria-hidden="true">
        答复摘录
      </p>
      <div className="runs-answer-body">
        <Markdown text={text.slice(0, 1000)} />
      </div>
    </div>
  );
}

function LinkedTodo({ items, sessionId }: { items: LedgerItem[]; sessionId: string }) {
  const item = items.find((entry) => entry.executionSessionId === sessionId);
  if (!item) return null;
  return (
    <p className="runs-linked">
      关联事项：
      <a href={`/todo.html?item=${encodeURIComponent(item.id)}`} target="_blank" rel="noopener noreferrer">
        {item.title}
      </a>
    </p>
  );
}

function RunFooter({
  run,
  onSession,
  onInspect,
  refresh,
}: {
  run: RunInfo;
  onSession: (id: string) => void;
  onInspect: (run: RunInfo) => void;
  refresh: () => void;
}) {
  const stop = () =>
    void runsApi
      .cancel(run.id)
      .then(refresh)
      .catch((error) => toast.error(String(error)));
  return (
    <footer className="runs-ticket-foot">
      <div className="runs-ticket-meta">
        <RunMeta run={run} />
      </div>
      <div className="runs-ticket-actions">
        <Button size="sm" variant="outline" onClick={() => onSession(run.sessionId)}>
          打开会话
        </Button>
        <Button size="sm" variant="outline" onClick={() => onInspect(run)}>
          诊断与子任务
        </Button>
        {activeRun(run) && (
          <Button size="sm" variant="outline" onClick={stop}>
            停止
          </Button>
        )}
      </div>
    </footer>
  );
}

interface Props {
  run: RunInfo;
  index: number;
  items: LedgerItem[];
  selected: boolean;
  onSession: (id: string) => void;
  onInspect: (run: RunInfo) => void;
  onOpen: (material: Material) => void;
  onRefresh: () => void;
}

export default function RunTicket({ run, index, items, selected, onSession, onInspect, onOpen, onRefresh }: Props) {
  return (
    <article
      className="runs-ticket"
      data-selected={selected ? 'true' : 'false'}
      data-status={run.status}
      aria-current={selected ? 'true' : undefined}
    >
      <div className="runs-ticket-stub" data-status={run.status} aria-hidden="true">
        <span className="runs-ticket-ordinal">{String(index + 1).padStart(2, '0')}</span>
        <span className="runs-ticket-dot" />
        <span className="runs-ticket-spine" />
      </div>
      <div className="runs-ticket-main">
        <header className="runs-ticket-head">
          <div className="runs-ticket-tags">
            <span className="runs-ticket-time">{new Date(run.createdAt).toLocaleString()}</span>
            {selected && (
              <m.span layoutId="runs-inspecting" data-motion="runs-inspecting" className="runs-ticket-now" transition={SPRING_SETTLE}>
                正在检视
              </m.span>
            )}
            <Badge variant="secondary" className="runs-status-badge">
              {runLabels[run.status]}
            </Badge>
          </div>
          <h2 className="runs-ticket-title" data-slot="card-title">
            {run.objective}
          </h2>
        </header>
        <div className="runs-ticket-body">
          <LinkedTodo items={items} sessionId={run.sessionId} />
          {run.answer && <RunAnswer text={run.answer} />}
          {run.error && (
            <p role="alert" className="runs-fault">
              {run.error}
            </p>
          )}
          <RunFiles runId={run.id} sessionId={run.sessionId} revision={run.updatedAt} onOpen={onOpen} />
        </div>
        <RunFooter run={run} onSession={onSession} onInspect={onInspect} refresh={onRefresh} />
      </div>
    </article>
  );
}
