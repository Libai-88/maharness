import type { AgentEvent, RunOptions, ToolContext, ToolDef, ToolResult } from '../../kernel/plugin-api';
import {
  acquireWriteLock,
  classifyError,
  effectiveToolSideEffect,
  shouldRetry,
  validateAgainstSchema,
  validateToolArguments,
} from './agent-runtime';
import { TaskStoppedError } from './provider-health';
import { assessToolApproval } from './tool-approval';

import { thrownToolResult, ToolTimeoutError } from './tool-timeout';

type SideEffect = ReturnType<typeof effectiveToolSideEffect>;

interface ToolExecutionOptions {
  tool: ToolDef;
  args: unknown;
  context: ToolContext;
  runId?: string;
  parentRunId?: string;
  acquireExecution?: RunOptions['acquireExecution'];
  effectJournal?: RunOptions['effectJournal'];
  onBeforeMutation?: RunOptions['onBeforeMutation'];
  effectKey?: string;
  effectStarted?: boolean;
  timeoutMs: number;
  policyApproved: boolean;
  emit?: (event: AgentEvent) => void;
}

/** 单次尝试的完整结果；`final` 表示命中副作用账本，直接返回，不进入重试判定。 */
interface AttemptOutcome {
  result: ToolResult;
  error?: unknown;
  settled: boolean;
  handlerStarted: boolean;
  callTimeoutMs: number;
  final?: boolean;
}

const TOOL_PERMISSION_DENIED: ToolResult = {
  ok: false,
  error: '当前用户无权执行此操作',
  failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' },
};

function quotaDenied(tctx: ToolContext): ToolResult | undefined {
  try {
    tctx.quota?.assertToolCall?.();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      failure: { code: 'TOOL_QUOTA', retryable: false, outcome: 'not_started' },
    };
  }
  return undefined;
}

/** Owns physical tool capacity, cancellation and safe retry boundaries. */
export class ToolExecutor {
  effectStarted: boolean;
  private emit?: (event: AgentEvent) => void;
  constructor(private readonly options: ToolExecutionOptions) {
    this.effectStarted = options.effectStarted ?? false;
    this.emit = options.emit;
  }

  /** 宿主在调用前注入当前 Run 的事件发射器（顶层执行器与嵌套 broker 共用）。 */
  setEmit(emit?: (event: AgentEvent) => void): void {
    this.emit = emit;
  }

  /** 写工具执行前触发旁路快照；快照失败不能阻断真实写入。 */
  private async beforeMutation(turn: number, readOnly: boolean): Promise<void> {
    if (readOnly || !this.options.onBeforeMutation) return;
    try {
      await this.options.onBeforeMutation(turn);
    } catch {
      /* 快照是旁路能力 */
    }
  }

  /** 权限、只读约束、审批门、参数 schema 与配额检查；全部通过返回 undefined。 */
  private preflight(approved: boolean, sideEffect: SideEffect): ToolResult | undefined {
    const { tool, context: tctx } = this.options;
    const denied =
      (tctx.principal?.role === 'readonly' && !tool.delegates && sideEffect !== 'none' && sideEffect !== 'read') ||
      (tool.permissions.includes('admin') && tctx.principal !== undefined && tctx.principal.role !== 'admin');
    if (denied) return TOOL_PERMISSION_DENIED;
    if (tctx.authorization?.readOnly && !tool.delegates && sideEffect !== 'none' && sideEffect !== 'read' && !approved)
      return { ok: false, needsApproval: true, approvalSummary: '当前任务的写入和外部变更需要用户批准' };
    if (!approved && !this.options.policyApproved) {
      const gate = assessToolApproval(tool, this.options.args, tctx);
      if (gate.needsApproval) return { ok: false, needsApproval: true, approvalSummary: gate.reason };
    }
    const issues = validateToolArguments(tool, this.options.args);
    if (issues.length)
      return { ok: false, error: issues.join('；'), failure: { code: 'TOOL_ARGS_SCHEMA', retryable: false, outcome: 'not_started' } };
    return quotaDenied(tctx);
  }

  /** 副作用账本：已完成直接复用结果；未知结果禁止自动重放；首次执行登记为已开始。 */
  private claimEffect(effectKey: string | undefined, journal: RunOptions['effectJournal']): ToolResult | undefined {
    if (!effectKey || !journal || this.effectStarted) return undefined;
    const claim = journal.claim(effectKey);
    if (claim.state === 'done' && claim.result) return claim.result;
    if (claim.state === 'pending')
      return {
        ok: false,
        error: '操作执行结果未知，禁止自动重放',
        failure: { code: 'EFFECT_OUTCOME_UNKNOWN', retryable: false, outcome: 'unknown' },
      };
    this.effectStarted = true;
    return undefined;
  }

  private retryable(result: ToolResult, attempt: number, maxAttempts: number): boolean {
    return result.failure?.retryable ?? shouldRetry(new Error(result.error ?? '工具失败'), attempt, maxAttempts);
  }

  private retryDetails(result: ToolResult, error: unknown) {
    const classified = classifyError(error ?? new Error(result.error ?? '工具失败'));
    const requested = result.failure?.retryDelayMs ?? this.options.tool.retry?.backoffMs ?? classified.retryDelayMs;
    const delay = Number.isFinite(requested) ? Math.min(300_000, Math.max(0, requested)) : 1200;
    return { classified, delay };
  }

  private resolveTimeout(): number {
    const { tool, args, timeoutMs } = this.options;
    return tool.executionTimeoutMs?.(args) ?? tool.timeoutMs ?? (tool.invokesTools ? 0 : timeoutMs);
  }

  /** 调用工具 handler，并在超时/取消时返回不确定性结果；物理容量始终等 handler 真正退出后释放。 */
  private async executeHandler(
    approved: boolean,
    approvalId: string | undefined,
    ac: AbortController,
    timeoutMs: number,
    onSettled: () => void,
  ): Promise<ToolResult> {
    const { tool, args, context: tctx } = this.options;
    const { invoke, delegate } = tctx;
    const abort = (signal?: AbortSignal) => (signal ? AbortSignal.any([ac.signal, signal]) : ac.signal);
    const handler = Promise.resolve().then(() =>
      tool.handler(args, {
        ...tctx,
        approved,
        approvalId,
        policyApproved: this.options.policyApproved === true,
        signal: ac.signal,
        emitEvent: this.emit,
        invoke: invoke ? (name, callArgs) => invoke(name, callArgs, ac.signal) : undefined,
        delegate: delegate ? (request, signal) => delegate(request, abort(signal)) : undefined,
      }),
    );
    const execution = handler.finally(onSettled);
    return withToolTimeout(execution, timeoutMs, () => ac.abort());
  }

  /** 获取写锁与执行容量；委托/编排类工具不占用物理执行槽，只由被调工具自行获取。 */
  private async acquireCapacity(
    tool: ToolDef,
    readOnlyEffect: boolean,
    signal: AbortSignal,
  ): Promise<{ release?: () => void; releaseWrite?: () => void }> {
    const { runId, parentRunId, context: tctx, acquireExecution } = this.options;
    const locks: { release?: () => void; releaseWrite?: () => void } = {};
    if (runId && !readOnlyEffect && !tool.delegates && !tool.invokesTools)
      locks.releaseWrite = await acquireWriteLock(tctx.sandboxRoot, parentRunId ?? runId, signal);
    if (!tool.delegates && !tool.invokesTools) locks.release = await acquireExecution?.(signal);
    return locks;
  }

  /** 一次物理尝试：获取写锁/执行容量 → 账本占位 → 旁路快照 → 调用 handler → 归一化失败。 */
  private async runAttempt(approved: boolean, approvalId: string | undefined, readOnlyEffect: boolean): Promise<AttemptOutcome> {
    const { tool, effectKey, effectJournal, context: tctx } = this.options;
    const signal = tctx.signal;
    const ac = new AbortController();
    const onClientAbort = () => ac.abort();
    if (signal?.aborted) ac.abort();
    else signal?.addEventListener('abort', onClientAbort, { once: true });
    let locks: { release?: () => void; releaseWrite?: () => void } = {};
    let handlerStarted = false;
    let handlerSettled = false;
    let callTimeoutMs = this.options.timeoutMs;
    const cleanup = () => {
      locks.release?.();
      locks.releaseWrite?.();
      locks = {};
      signal?.removeEventListener('abort', onClientAbort);
    };
    const settle = () => {
      handlerSettled = true;
      cleanup();
    };
    const outcome = (result: ToolResult, error?: unknown, final?: boolean): AttemptOutcome => ({
      result,
      error,
      settled: handlerSettled,
      handlerStarted,
      callTimeoutMs,
      final,
    });
    try {
      locks = await this.acquireCapacity(tool, readOnlyEffect, ac.signal);
      if (ac.signal.aborted) throw new TaskStoppedError('已停止');
      const claimed = this.claimEffect(effectKey, effectJournal);
      if (claimed) return outcome(claimed, undefined, true);
      await this.beforeMutation(tctx.turn, readOnlyEffect);
      callTimeoutMs = this.resolveTimeout();
      if (!Number.isFinite(callTimeoutMs) || callTimeoutMs < 0) throw new Error('TOOL_TIMEOUT_INVALID');
      handlerStarted = true;
      return outcome(await this.executeHandler(approved, approvalId, ac, callTimeoutMs, settle));
    } catch (err) {
      const replaySafe = readOnlyEffect && !tool.invokesTools;
      return outcome(thrownToolResult(err, tool.name, callTimeoutMs, replaySafe, handlerStarted, ac.signal.aborted), err);
    } finally {
      // A timeout reports uncertainty; physical capacity remains occupied until the handler exits.
      if (!handlerStarted) cleanup();
    }
  }

  /** 非重试结果的收尾：释放误占的账本状态、校验输出 schema、补齐缺省失败分类。 */
  private finalize(outcome: AttemptOutcome, effectKey: string | undefined, replaySafeEffect: boolean): ToolResult {
    const { tool, effectJournal } = this.options;
    const { result } = outcome;
    if (result.needsApproval && effectKey && this.effectStarted && effectJournal?.release) {
      effectJournal.release(effectKey);
      this.effectStarted = false;
    }
    if (result.ok && validateAgainstSchema(result.data, tool.outputSchema).length)
      return {
        ...result,
        ok: false,
        error: `工具 ${tool.name} 输出不符合 schema`,
        failure: {
          code: 'TOOL_OUTPUT_SCHEMA',
          retryable: false,
          outcome: replaySafeEffect ? 'not_started' : tool.invokesTools ? 'unknown' : 'applied',
        },
      };
    if (!result.ok && !result.needsApproval && !result.failure)
      return {
        ...result,
        failure: {
          code: 'TOOL_EXECUTION',
          retryable: replaySafeEffect,
          outcome: replaySafeEffect || !outcome.handlerStarted ? 'not_started' : 'unknown',
        },
      };
    return result;
  }

  private async waitBeforeRetry(outcome: AttemptOutcome): Promise<ToolResult | undefined> {
    const { tool, context: tctx, runId } = this.options;
    const { classified, delay } = this.retryDetails(outcome.result, outcome.error);
    tctx.trace
      .startStep({
        traceId: tctx.traceId ?? runId ?? 'tool',
        turn: tctx.turn,
        type: 'system',
        name: 'tool-retry',
        parentId: tctx.stepId,
      })
      .finish({
        outputSummary: `${tool.name}: ${classified.code}，${delay}ms 后重试`,
        errorCategory: classified.category,
        retryable: true,
        retryDelayMs: delay,
      });
    try {
      await abortableDelay(delay, tctx.signal);
    } catch (err) {
      if (tctx.signal?.aborted) return { ok: false, error: '已停止' };
      throw err;
    }
    return undefined;
  }

  async invoke(approved: boolean, approvalId?: string): Promise<ToolResult> {
    const options = this.options;
    const { tool, effectKey, context: tctx } = options;
    if (tctx.signal?.aborted) throw new TaskStoppedError('已停止');
    const sideEffect = effectiveToolSideEffect(tool, options.args);
    const blocked = this.preflight(approved, sideEffect);
    if (blocked) return blocked;
    const readOnlyEffect = sideEffect === 'none' || sideEffect === 'read';
    const replaySafeEffect = readOnlyEffect && !tool.invokesTools;
    const maxAttempts =
      replaySafeEffect && tool.idempotent && tool.retry ? Math.max(1, Math.min(3, Math.floor(tool.retry.maxAttempts ?? 2))) : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const outcome = await this.runAttempt(approved, approvalId, readOnlyEffect);
      if (outcome.final) return outcome.result;
      const retry =
        outcome.settled && !outcome.result.ok && attempt + 1 < maxAttempts && this.retryable(outcome.result, attempt, maxAttempts);
      if (!retry) return this.finalize(outcome, effectKey, replaySafeEffect);
      const stopped = await this.waitBeforeRetry(outcome);
      if (stopped) return stopped;
    }
    return { ok: false, error: '工具重试耗尽' };
  }
}

async function withToolTimeout<T>(p: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  if (!ms || ms <= 0) return p;
  // 消费超时后迟到的 rejection，避免未处理异常。
  p.catch(() => {
    /* 迟到 rejection 已处理 */
  });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new ToolTimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new TaskStoppedError('已停止'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new TaskStoppedError('已停止'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
