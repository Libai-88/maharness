import type { RunService } from '../run-service';
import type { LoopbackSpawnResult, LoopbackSubagentOutcome, LoopbackTurnCall } from './types';

interface HubEntry {
  tenantId: string;
  abort: AbortController;
  outcome?: LoopbackSubagentOutcome;
  promise: Promise<LoopbackSubagentOutcome>;
}

interface ChildRequest {
  objective: string;
  instructions?: string;
}

interface ChildCreatedEvent {
  type: string;
  data: Record<string, unknown>;
}

function outcomeOf(result: Awaited<ReturnType<RunService['delegate']>>): LoopbackSubagentOutcome {
  const failed = result.cancelled || Boolean(result.error);
  return {
    status: result.cancelled ? 'cancelled' : failed ? 'failed' : 'completed',
    ...(result.answer ? { answer: result.answer.slice(0, 4000) } : {}),
    ...(result.error ? { error: result.error } : {}),
  };
}

/** 把 loopback 的 Spawn/Wait/Cancel 映射到宿主内部只读子任务（RunService.delegate），不把凭据传给子任务。 */
export class LoopbackSubagentHub {
  private readonly entries = new Map<string, HubEntry>();

  constructor(private readonly runs: Pick<RunService, 'active' | 'subscribe' | 'delegate' | 'cancel'>) {}

  async spawn(input: ChildRequest, turn: LoopbackTurnCall): Promise<LoopbackSpawnResult> {
    const parentId = turn.binding.runId;
    if (!this.runs.active.has(parentId)) {
      return { ok: false, error: 'PARENT_NOT_ACTIVE: 父任务不在执行中，不能派生内部子任务' };
    }
    const abort = new AbortController();
    const created = this.captureChild(parentId, input.objective);
    const promise = this.startDelegate(parentId, turn.binding.tenantId, input, abort.signal);
    const childRunId = created.take();
    created.off();
    if (!childRunId) {
      abort.abort('spawn_failed');
      await promise.catch(() => undefined);
      return { ok: false, error: 'SPAWN_FAILED: 未收到子任务创建回执' };
    }
    const entry: HubEntry = { tenantId: turn.binding.tenantId, abort, promise };
    this.entries.set(childRunId, entry);
    void promise.then((outcome) => {
      entry.outcome = outcome;
    });
    return { ok: true, childRunId };
  }

  async wait(childRunId: string, timeoutMs: number): Promise<LoopbackSubagentOutcome> {
    const entry = this.entries.get(childRunId);
    if (!entry) return { status: 'unknown', error: '子任务不存在或不属于当前父轮次' };
    if (entry.outcome) return entry.outcome;
    return new Promise<LoopbackSubagentOutcome>((resolve) => {
      const timer = setTimeout(() => resolve({ status: 'running' }), timeoutMs);
      timer.unref?.();
      void entry.promise.then((outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
  }

  async cancel(childRunId: string, turn: LoopbackTurnCall): Promise<void> {
    const entry = this.entries.get(childRunId);
    entry?.abort.abort('parent_turn_revoked');
    try {
      this.runs.cancel(childRunId, entry?.tenantId ?? turn.binding.tenantId);
    } catch {
      /* 任务已终态或不存在时取消是幂等的 */
    }
  }

  private captureChild(parentId: string, objective: string) {
    let childRunId: string | undefined;
    const listener = (event: ChildCreatedEvent) => {
      if (event.type !== 'child_created' || event.data.objective !== objective) return;
      if (typeof event.data.runId === 'string' && !this.entries.has(event.data.runId)) childRunId ??= event.data.runId;
    };
    const off = this.runs.subscribe(parentId, listener as never);
    return {
      take: () => childRunId,
      off,
    };
  }

  private startDelegate(parentId: string, tenantId: string, input: ChildRequest, signal: AbortSignal): Promise<LoopbackSubagentOutcome> {
    if (!this.runs.active.has(parentId)) return Promise.resolve({ status: 'failed', error: '父任务已结束' });
    return this.runs
      .delegate(
        parentId,
        tenantId,
        {
          objective: input.objective,
          ...(input.instructions ? { instructions: input.instructions } : {}),
          tools: 'read',
          maxTurns: 12,
        },
        signal,
      )
      .then(outcomeOf)
      .catch((error: unknown) => ({ status: 'failed', error: error instanceof Error ? error.message : String(error) }));
  }
}
