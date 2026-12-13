import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { activeRun, type RunInfo } from '../run-api';
import { runFilesApi, type RunFileTurns } from '../run-file-api';
import { useRunFileRewind } from '../use-run-file-rewind';
import RunFileRewindDialog from './RunFileRewindDialog';

/** 按轮文件回滚：只改文件，不重置对话/断点；冲突时整次拒绝。 */
export default function RunFileChanges({ run }: { run: RunInfo }) {
  const [data, setData] = useState<RunFileTurns | null>(null);
  const refresh = () => {
    void runFilesApi
      .turns(run.id)
      .then(setData)
      .catch(() => setData(null));
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 任务结束状态变化时需要重新读取快照
  useEffect(refresh, [run.id, run.status]);
  const rewind = useRunFileRewind(run, refresh);
  if (!data?.turns.length) return null;
  const closed = !activeRun(run);

  return (
    <section aria-label="文件回滚" className="flex flex-col gap-2">
      <h3 className="font-medium">文件改动</h3>
      <p className="text-xs text-muted-foreground">回滚只恢复工作区文件，不会重置对话或断点；检测到用户改动会拒绝。</p>
      {data.turns.map((turn) => (
        <div key={turn.turn} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">第 {turn.turn + 1} 轮</span>
          <span className="text-xs text-muted-foreground">{turn.changedFiles} 个文件变化</span>
          {!turn.restorable && <span className="text-xs text-muted-foreground">{turn.reason ?? '不可回滚'}</span>}
          <Button
            size="sm"
            variant="outline"
            disabled={!closed || !turn.restorable || !turn.changedFiles || rewind.busy}
            onClick={() => void rewind.plan(turn.turn)}
          >
            回滚到此轮之前
          </Button>
        </div>
      ))}
      {rewind.error && <p className="text-xs text-destructive">{rewind.error}</p>}
      <RunFileRewindDialog preview={rewind.preview} busy={rewind.busy} onClose={rewind.close} onApply={() => void rewind.apply()} />
    </section>
  );
}
