// core/subagent/external/acp-adapter.ts —— 原生 Agent Client Protocol (ACP v1) 本地引擎适配器。
// 通过子进程 stdio 完成 initialize → session/(load|new) → session/prompt → session/update 流式收集，
// 支持代理侧 session/request_permission、session/cancel 取消、会话恢复、并发/重试/成本上限与调度观测。
import { AcpChildRuntime } from './acp-child-runtime';
import { type AcpAttemptContext, rpcErrorResult, runAcpConversation } from './acp-session';
import { type EngineLease, EngineQueueError, LocalEngineScheduler } from './local-engine-scheduler';
import { failedEngineResult } from './local-engine-result';
import { clampEngineInt, resolveLocalExecutable } from './local-engine-utils';
import type {
  EngineAdapter,
  EngineCapabilities,
  EngineProbeResult,
  EngineRuntimeStatus,
  ExternalAgentConfig,
  ExternalAgentResult,
  ExternalAgentRunRequest,
} from './types';

export { selectPermissionOutcome } from './acp-session';

export class AcpExternalAgentAdapter implements EngineAdapter {
  readonly protocol = 'acp' as const;
  readonly engineVersion = 1 as const;
  readonly id: string;
  readonly displayName: string;
  readonly timeoutMs: number;
  readonly allowWrite: boolean;
  readonly maxConcurrency: number;
  readonly sessionResume: boolean;
  readonly maxRetries: number;
  readonly maxCostUsd: number;
  private readonly command: string;
  private readonly args: string[];
  private readonly scheduler: LocalEngineScheduler;
  private readonly sessionIds = new Map<string, string>();

  constructor(config: ExternalAgentConfig) {
    this.id = config.id;
    this.displayName = config.displayName ?? config.id;
    this.command = config.command;
    this.args = config.args ?? [];
    this.timeoutMs = clampEngineInt(config.timeoutMs, 120_000, 1_000, 600_000);
    this.allowWrite = config.allowWrite === true;
    this.maxConcurrency = clampEngineInt(config.maxConcurrency, 2, 1, 8);
    this.sessionResume = config.sessionResume === true;
    this.maxRetries = clampEngineInt(config.maxRetries, 0, 0, 3);
    this.maxCostUsd = typeof config.maxCostUsd === 'number' && Number.isFinite(config.maxCostUsd) ? Math.max(0, config.maxCostUsd) : 0;
    this.scheduler = new LocalEngineScheduler({
      maxConcurrency: this.maxConcurrency,
      minIntervalMs: clampEngineInt(config.minIntervalMs, 500, 0, 60_000),
      rateLimitCooldownMs: clampEngineInt(config.rateLimitCooldownMs, 60_000, 0, 600_000),
      queueLimit: clampEngineInt(config.maxQueue, 8, 0, 64),
    });
  }

  async probe(): Promise<EngineProbeResult> {
    const checkedAt = Date.now();
    const started = Date.now();
    const resolvedPath = resolveLocalExecutable(this.command);
    return {
      ok: resolvedPath !== undefined,
      engineId: this.id,
      command: this.command,
      ...(resolvedPath ? { resolvedPath } : { error: `找不到可执行文件：${this.command}` }),
      durationMs: Date.now() - started,
      checkedAt,
    };
  }

  status(): EngineRuntimeStatus {
    return this.scheduler.snapshot(this.id);
  }

  capabilities(): EngineCapabilities {
    return { read: true, review: true, write: this.allowWrite, resume: this.sessionResume };
  }

  async run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult> {
    let last: ExternalAgentResult | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const result = await this.runAttempt(request);
      last = { ...result, attempts: attempt + 1 };
      if (result.ok) {
        const cost = result.usage?.costUsd;
        if (this.maxCostUsd > 0 && cost !== undefined && cost > this.maxCostUsd) {
          return {
            ...last,
            ok: false,
            answer: undefined,
            failure: 'cost_exceeded',
            error: `外部引擎本次成本 $${cost.toFixed(4)} 超过上限 $${this.maxCostUsd.toFixed(4)}`,
          };
        }
        return last;
      }
      if (result.failure !== 'nonzero_exit' || request.signal?.aborted) return last;
    }
    return last ?? failedEngineResult('spawn_error', '外部代理未执行', 0);
  }

  private runAttempt(request: ExternalAgentRunRequest): Promise<ExternalAgentResult> {
    const started = Date.now();
    if (!request.objective.trim()) return Promise.resolve(failedEngineResult('invalid_output', '目标不能为空', 0));
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (request.signal?.aborted) controller.abort();
    else request.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timeout = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      Math.max(1, Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs)),
    );
    const cleanup = () => {
      clearTimeout(timeout);
      request.signal?.removeEventListener('abort', onExternalAbort);
    };
    return this.runScheduled(request, started, controller.signal, () => timedOut).finally(cleanup);
  }

  private async runScheduled(
    request: ExternalAgentRunRequest,
    started: number,
    signal: AbortSignal,
    isTimedOut: () => boolean,
  ): Promise<ExternalAgentResult> {
    let lease: EngineLease;
    try {
      lease = await this.scheduler.acquire(signal);
    } catch (error) {
      if (isTimedOut()) return failedEngineResult('timeout', '外部代理执行超时', Date.now() - started);
      if (error instanceof EngineQueueError && error.code === 'engine_busy') {
        return failedEngineResult('engine_busy', error.message, Date.now() - started);
      }
      return failedEngineResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true });
    }
    const settle = (result: ExternalAgentResult) => {
      this.scheduler.recordResult(result);
      if (result.ok && this.sessionResume && result.externalSessionId) {
        this.sessionIds.set(request.workspace, result.externalSessionId);
      }
      return result;
    };
    try {
      if (isTimedOut())
        return settle(failedEngineResult('timeout', '外部代理执行超时', Date.now() - started, { queueWaitMs: lease.waitedMs }));
      if (signal.aborted) {
        return settle(
          failedEngineResult('cancelled', '外部代理已取消', Date.now() - started, {
            cancelled: true,
            queueWaitMs: lease.waitedMs,
          }),
        );
      }
      const previousSessionId = this.sessionResume ? this.sessionIds.get(request.workspace) : undefined;
      const result = await this.spawnAndWait({
        request,
        started,
        signal,
        isTimedOut,
        queueWaitMs: lease.waitedMs,
        ...(previousSessionId ? { previousSessionId } : {}),
      });
      return settle(result);
    } finally {
      lease.release();
    }
  }

  private spawnAndWait(context: AcpAttemptContext): Promise<ExternalAgentResult> {
    return new Promise((resolve) => {
      const runtime = new AcpChildRuntime({
        command: this.command,
        args: this.args,
        allowWrite: this.allowWrite,
        context,
        onExit: resolve,
      });
      runtime.start();
      void runAcpConversation(runtime.transport, runtime.state, context, context.previousSessionId, this.timeoutMs)
        .then((result) => runtime.finish(result))
        .catch((error) => runtime.finish(rpcErrorResult(error, context.started, context.queueWaitMs)));
    });
  }
}
