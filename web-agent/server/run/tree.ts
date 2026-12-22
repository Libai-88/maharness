import type { RunRecord } from '../../kernel/run';
import type { RunArtifact, RunRepository } from '../run-store';

/** 按父子关系收集后代运行；seen 防止异常数据形成环。 */
export function descendantRuns(runs: RunRepository, runId: string, tenantId: string): RunRecord[] {
  const seen = new Set<string>([runId]);
  const pending = [runId];
  const out: RunRecord[] = [];
  while (pending.length) {
    const current = pending.shift();
    if (!current) continue;
    for (const child of runs.children(current, tenantId)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      pending.push(child.id);
    }
  }
  return out;
}

/** 任务树产物：父任务视图覆盖它委派出的全部子任务产物。 */
export function runTreeArtifacts(runs: RunRepository, runId: string, tenantId: string): RunArtifact[] {
  return [runId, ...descendantRuns(runs, runId, tenantId).map((run) => run.id)].flatMap((id) => runs.artifacts(id));
}
