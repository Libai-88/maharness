import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { activeRun, type RunInfo } from '../run-api';
import { runFilesApi, type RunFileTurn, type RunFileTurns } from '../run-file-api';
import { useRunFileRewind } from '../use-run-file-rewind';
import RunFileRewindDialog from './RunFileRewindDialog';

function FileSection({ children }: { children: ReactNode }) {
  return (
    <section aria-label="文件回滚" className="flex flex-col gap-2">
      <h3 className="font-medium">文件改动</h3>
      {children}
    </section>
  );
}

function FileTurnRow({ turn, closed, busy, onPlan }: { turn: RunFileTurn; closed: boolean; busy: boolean; onPlan: () => void }) {
  return (
    <div className="rd-turn flex flex-wrap items-center gap-2">
      <span className="rd-turn-index text-sm">第 {turn.turn + 1} 轮</span>
      <span className="rd-turn-count text-xs text-muted-foreground">{turn.changedFiles} 个文件变化</span>
      {!turn.restorable && <span className="rd-turn-reason text-xs text-muted-foreground">{turn.reason ?? '不可回滚'}</span>}
      <Button
        size="sm"
        variant="outline"
        className="rd-turn-btn"
        disabled={!closed || !turn.restorable || !turn.changedFiles || busy}
        onClick={onPlan}
      >
        回滚到此轮之前
      </Button>
    </div>
  );
}

function RetryNotice({ message, loading, onRetry }: { message: string; loading: boolean; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <p role="alert" className="rd-inline-alert text-xs text-destructive">
        {message}
      </p>
      <Button size="sm" variant="outline" onClick={onRetry} disabled={loading}>
        重试
      </Button>
    </div>
  );
}

/** 按轮文件回滚：只改文件，不重置对话/断点；冲突时整次拒绝。 */
export default function RunFileChanges({ run }: { run: RunInfo }) {
  const [data, setData] = useState<RunFileTurns | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    setLoading(true);
    setError('');
    void runFilesApi
      .turns(run.id)
      .then(setData)
      .catch((cause) => {
        setData(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setLoading(false));
  }, [run.id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 任务结束状态变化时需要重新读取快照
  useEffect(refresh, [refresh, run.status]);
  const rewind = useRunFileRewind(run, refresh);

  if (loading && !data) {
    return (
      <FileSection>
        <p className="rd-hint text-xs text-muted-foreground">正在读取文件快照…</p>
      </FileSection>
    );
  }
  if (error && !data?.turns?.length) {
    return (
      <FileSection>
        <RetryNotice message={`文件快照读取失败：${error}`} loading={loading} onRetry={refresh} />
      </FileSection>
    );
  }
  if (!data?.turns?.length) return null;
  const closed = !activeRun(run);

  return (
    <FileSection>
      <p className="rd-hint text-xs text-muted-foreground">
        回滚只恢复工作区文件，不会重置对话或断点；用户改动会尽量按行合并，冲突时拒绝。
      </p>
      {data.lastError && (
        <p role="alert" className="rd-inline-alert text-xs text-destructive">
          上次文件快照失败：{data.lastError}。下一轮写入前会自动重试。
        </p>
      )}
      {data.retentionTurns && (
        <p className="rd-hint text-xs text-muted-foreground">最多保留最近 {data.retentionTurns} 轮快照，更早的轮次不可回滚。</p>
      )}
      {data.turns.map((turn) => (
        <FileTurnRow key={turn.turn} turn={turn} closed={closed} busy={rewind.busy} onPlan={() => void rewind.plan(turn.turn)} />
      ))}
      {(error || rewind.error) && <RetryNotice message={error || rewind.error} loading={loading} onRetry={refresh} />}
      <RunFileRewindDialog preview={rewind.preview} busy={rewind.busy} onClose={rewind.close} onApply={() => void rewind.apply()} />
    </FileSection>
  );
}
