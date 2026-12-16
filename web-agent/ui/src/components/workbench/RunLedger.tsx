import { relativeRunTime } from '../../workbench';
import { runLabels, type RunInfo } from '../../run-api';

interface Props {
  runs: RunInfo[];
  onSession: (id: string) => void;
}

function statusDot(status: RunInfo['status']): string {
  if (status === 'running' || status === 'queued' || status === 'stopping') return 'bg-state-warning';
  if (status === 'completed') return 'bg-state-success';
  if (status === 'failed') return 'bg-state-danger';
  return 'bg-muted-foreground/50';
}

function statusText(status: RunInfo['status']): string {
  if (status === 'completed') return 'text-state-success';
  if (status === 'failed') return 'text-state-danger';
  if (status === 'running' || status === 'waiting_approval') return 'text-state-warning';
  return 'text-muted-foreground';
}

export default function RunLedger({ runs, onSession }: Props) {
  return (
    <section data-testid="workbench-runs" className="border-t border-border/60 pt-4">
      <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">刚才的进展</p>
      <p className="mt-1 text-xs text-muted-foreground">点开一行，继续看对应会话。</p>
      {runs.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">还没有运行记录。</p>
      ) : (
        <ul className="mt-2 flex flex-col">
          {runs.slice(0, 5).map((run) => (
            <li key={run.id}>
              <button
                type="button"
                onClick={() => onSession(run.sessionId)}
                className="group flex w-full items-center gap-3 border-b border-border/50 py-2.5 text-left transition-colors duration-[var(--motion-fast)] last:border-b-0 hover:bg-muted/40 focus-visible:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <span className="w-14 shrink-0 text-[11px] tabular-nums text-muted-foreground">{relativeRunTime(run.updatedAt)}</span>
                <span className={`size-1.5 shrink-0 rounded-full ${statusDot(run.status)}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm" title={run.objective}>
                  {run.objective}
                </span>
                <span className={`shrink-0 text-[11px] font-medium ${statusText(run.status)}`}>{runLabels[run.status] ?? run.status}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
