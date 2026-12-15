import type { Blackboard, NormalizedParallelTask, ParallelTaskResult } from './types';

/** 成功结论写入会话共享黑板；黑板不可写不影响任务结果。 */
export function publishTaskResult(
  blackboard: Blackboard | undefined,
  sessionId: string,
  tenantId: string | undefined,
  batchId: string,
  batchKey: string,
  task: NormalizedParallelTask,
  result: ParallelTaskResult,
): void {
  if (!task.publish || !result.ok || !blackboard) return;
  try {
    blackboard.put(
      sessionId,
      `${batchKey}:${task.id}`,
      {
        objective: task.objective,
        answer: String(result.answer ?? '').slice(0, 12_000),
        traceId: result.traceId,
        dependsOn: task.dependsOn,
      },
      ['parallel', batchId, ...task.dependsOn],
      tenantId,
    );
  } catch {
    /* 黑板不可写不影响任务结果 */
  }
}
