import { useState } from 'react';
import { toast } from 'sonner';
import type { RunInfo } from './run-api';
import { runFilesApi, type RunFileRewind } from './run-file-api';

/** 文件回滚的 dry-run 与确认执行；冲突响应直接转成预览。 */
export function useRunFileRewind(run: RunInfo, onApplied: () => void) {
  const [preview, setPreview] = useState<RunFileRewind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const plan = async (turn: number) => {
    setBusy(true);
    setError('');
    try {
      setPreview(await runFilesApi.rewind(run.id, turn));
    } catch (cause) {
      const detail = (cause as { detail?: { plan?: RunFileRewind['plan'] } }).detail;
      if (detail?.plan) setPreview({ ok: false, dryRun: true, plan: detail.plan });
      else setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      const result = await runFilesApi.rewind(run.id, preview.plan.turn, false);
      setPreview(null);
      toast.success(
        `文件已回滚：恢复 ${result.restored ?? 0} 个，删除 ${result.deleted ?? 0} 个${
          result.merged ? `，其中 ${result.merged} 个保留了你的改动` : ''
        }`,
      );
      onApplied();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return { preview, busy, error, plan, apply, close: () => setPreview(null) };
}
