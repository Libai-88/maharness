/** 回滚 staging 的有界调度；失败后不再启动新任务，并清理已完成项的临时文件。 */
import { rmSync } from 'node:fs';
import type { MergeLimiter } from './workspace-snapshot-merge';
import type { StagedChange } from './workspace-snapshot-model';
import type { RewindChange } from './workspace-snapshot-types';

export async function stageChanges(
  changes: readonly RewindChange[],
  limiter: MergeLimiter,
  stage: (change: RewindChange) => Promise<StagedChange>,
): Promise<StagedChange[]> {
  const staged: Array<StagedChange | undefined> = new Array(changes.length);
  let next = 0;
  let failure: unknown;
  const worker = async (): Promise<void> => {
    while (failure === undefined) {
      const index = next++;
      if (index >= changes.length) return;
      const change = changes[index];
      if (!change) return;
      try {
        staged[index] = await limiter.run(() => {
          if (failure !== undefined) throw failure;
          return stage(change);
        });
      } catch (error) {
        failure ??= error;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limiter.concurrency, changes.length) }, () => worker()));
  if (failure !== undefined) {
    for (const item of staged) if (item) rmSync(item.temp, { force: true });
    throw failure;
  }
  return staged as StagedChange[];
}
