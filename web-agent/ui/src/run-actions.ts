import { runsApi, type RunInfo } from './run-api';
import { toast } from 'sonner';

export function refreshRun(runRef: { current: RunInfo | null }, apply: (run: RunInfo) => void) {
  const run = runRef.current;
  if (!run) return;
  void runsApi
    .get(run.id)
    .then((latest) => {
      if (latest.id === run.id) apply(latest);
    })
    .catch((error) => toast.error(String(error)));
}

export async function queueSupplement(runRef: { current: RunInfo | null }, text: string, apply: (run: RunInfo) => void) {
  const run = runRef.current;
  if (!run) throw new Error('当前没有运行中的任务');
  await runsApi.supplement(run.id, text);
  void runsApi
    .get(run.id)
    .then((latest) => {
      if (latest.id === runRef.current?.id) apply(latest);
    })
    .catch(() => undefined);
}
