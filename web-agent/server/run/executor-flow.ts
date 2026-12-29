// server/run/executor-flow.ts —— 执行循环的输入装配、事件消费与收尾（ADR 0008）
//
// 从 executor.ts 抽出：语句顺序、事务边界、事件先后与原实现一致。
import type { AgentEvent, RunOptions } from '../../kernel/loop';
import type { RunRecord } from '../../kernel/run';
import { RUN_TERMINAL } from '../../kernel/run';
import type { TaskPluginSession } from '../../kernel/task-plugins';
import { takeMessagesHandler, checkpointHandler, applyErrorEvent, settleAssistantDone } from './executor-support';
import { statusAfterAbort, statusOnEvent } from './state';
import type { ExecutionContext, ExecutorRuntime, RunsRepo } from './executor-start';

type Checkpoint = NonNullable<RunOptions['onCheckpoint']>;

function costBudget(record: RunRecord): number | undefined {
  return record.budgetPolicy !== 'enforce' || record.budgetUsd === undefined ? undefined : Math.max(0, record.budgetUsd - record.cost);
}

/** 先结束轮次文件快照，再落 checkpoint；tool_pending 表示同一轮还没结束。 */
async function saveCheckpoint(options: RunOptions, save: Checkpoint, ...args: Parameters<Checkpoint>): Promise<void> {
  const [turn, , , step] = args;
  if (step?.phase !== 'tool_pending') await options.onSnapshotEnd?.(turn);
  await save(...args);
}

export interface RunLoopState {
  reasoning: string;
  completed: boolean;
  /** 最后一轮被强制收尾且未通过验收：终态按 interrupted 保留续跑语义，而不是 failed/completed。 */
  forcedFinal: boolean;
  /** 本轮最近一个 tool_result.view；最终 assistant 消息落库时带上（一条消息最多一个）。 */
  view?: unknown;
}

/** 模型只见过 provider 的 tool_call_id，真实 run 的记录主键是随机 UUID；这里做双向映射供读回与提示。 */
export function createToolJournal(repo: RunsRepo, record: RunRecord): NonNullable<RunOptions['toolJournal']> {
  const externalByResult = new Map<string, string>();
  const resultByExternal = new Map<string, string>();
  return {
    start: (id, name, args, meta) => repo.startTool(record.id, id, name, args, meta),
    finish: (id, result) => repo.finishTool(record.id, id, result),
    alias: (externalId, id) => {
      if (!externalId || externalId === id || resultByExternal.has(externalId)) return;
      resultByExternal.set(externalId, id);
      externalByResult.set(id, externalId);
    },
    read: (id, offset, limit) => repo.readTool(record.id, resultByExternal.get(id) ?? id, offset, limit),
    latest: (name) => repo.latestTool(record.id, name),
    recent: (limit = 5) =>
      repo
        .toolCalls(record.id)
        .filter((call) => call.status === 'succeeded')
        .slice(-Math.max(1, limit))
        .reverse()
        .map((call) => ({ id: externalByResult.get(call.id) ?? call.id, name: call.name })),
  };
}

export function buildRunnerInput(
  runtime: ExecutorRuntime,
  repo: RunsRepo,
  record: RunRecord,
  abort: AbortController,
  ctx: ExecutionContext,
): RunOptions {
  const { options, account, modelHistory, cp } = ctx;
  const persistCheckpoint = checkpointHandler(repo, record, modelHistory, account, cp);
  return {
    ...options,
    modelCallsManaged: true,
    messages: modelHistory(cp.history),
    traceId: record.id,
    startedAt: record.createdAt,
    runId: record.id,
    executionId: record.id,
    sessionId: record.sessionId,
    // 顶层 run 按会话共享谱系（跨轮 routing key 稳定）；子代理独立谱系，避免污染/覆盖父会话缓存观测。
    promptCacheLineage: record.parentId ? `sub:${record.id}` : record.sessionId,
    scope: record.sessionId,
    tenantId: record.tenantId,
    principalRole: record.principalRole,
    parentRunId: record.parentId,
    parentStepId: record.parentStepId,
    authorization: record.authorization,
    sandboxRoot: record.authorization.workspace,
    signal: abort.signal,
    costBudget: costBudget(record),
    restoredCostUsd: record.cost,
    restoredToolResults: cp.toolResults,
    restoredEnabledTools: cp.enabledTools,
    restoredReleasedTools: cp.releasedTools,
    turnOffset: cp.turn + 1,
    acquireExecution: (signal) => runtime.pool.acquire(record.rootId, signal),
    availableBudget: () => (record.budgetPolicy === 'enforce' ? repo.availableBudget(record) : undefined),
    delegate: (request, signal) => runtime.delegate(record.id, record.tenantId, request, signal),
    ...(record.harnessProfile === 'freehand' || runtime.env.historyArchive === false
      ? {}
      : { historyArchive: historyArchiveOf(repo, record, modelHistory) }),
    toolJournal: createToolJournal(repo, record),
    task: taskOf(record),
    effectJournal: {
      peek: (key) => runtime.env.store.peekToolEffect(record.id, key),
      claim: (key) => runtime.env.store.claimToolEffect(record.id, key),
      release: (key) => runtime.env.store.releaseToolEffect(record.id, key),
      complete: (key, result) => runtime.env.store.completeToolEffect(record.id, key, result),
    },
    takeMessages: takeMessagesHandler(runtime, repo, record, modelHistory, cp),
    onCheckpoint: (turn, history, evidence, step) => saveCheckpoint(options, persistCheckpoint, turn, history, evidence, step),
    onUsage: (usage) => account.recordUsage(usage),
    onUsageStatus: (status) => account.recordUsageStatus(status),
  };
}

function historyArchiveOf(repo: RunsRepo, record: RunRecord, modelHistory: ExecutionContext['modelHistory']) {
  return {
    save: (history: Parameters<typeof modelHistory>[0]) => repo.archiveHistory(record.id, modelHistory(history)),
    search: (query: string, offset: number, limit: number) => repo.searchHistory(record.id, query, offset, limit),
    read: (id: string, offset: number, limit: number) => repo.readHistory(record.id, id, offset, limit),
  };
}

function taskOf(record: RunRecord): RunOptions['task'] {
  if (!record.acceptance?.length && !record.deadlineAt) return undefined;
  return { objective: record.objective, acceptance: record.acceptance ?? [], deadlineAt: record.deadlineAt };
}

/** 单个事件的副作用：状态推进、交付结算、错误落账、验收结果、事件发布。 */
function appendStreamOrUpdate(repo: RunsRepo, record: RunRecord, type: string, data: Record<string, unknown>) {
  // 生产 RunRepository 走 appendStreamEvent（delta 不全行重写）；测试极简 mock 仅有 update 时安全回退。
  if (typeof repo.appendStreamEvent === 'function') return repo.appendStreamEvent(record, type, data);
  return repo.update(record, {}, type, data);
}

export function consumeEvent(
  runtime: ExecutorRuntime,
  repo: RunsRepo,
  record: RunRecord,
  event: AgentEvent,
  account: ExecutionContext['account'],
  state: RunLoopState,
): void {
  const nextStatus = statusOnEvent(record.status, event.type);
  if (nextStatus) runtime.publish(repo.update(record, { status: nextStatus }));
  if (event.type === 'reasoning') state.reasoning += event.text;
  if (event.type === 'tool_result' && event.view !== undefined) state.view = event.view;
  if (event.type === 'assistant_done') {
    const settled = settleAssistantDone(runtime, repo, record, account, event, state.reasoning, state.view);
    if (settled !== 'empty') {
      state.completed = settled.completed;
      state.forcedFinal = settled.forcedFinal === true;
    }
  } else if (event.type === 'error') {
    applyErrorEvent(record, event);
  } else if (event.type === 'task_verified' || event.type === 'task_partial' || event.type === 'task_failed') {
    record.verification = event;
  } else if (event.type === 'handoff') {
    // 角色接管闭环：本轮终止后把目标角色写入会话，下一轮 prepare 据此切换提示词与工具范围。
    runtime.env.store.updateSession(record.sessionId, { role: event.role === 'main' ? '' : event.role });
  }
  if (event.type !== 'assistant_done') {
    const { type, ...data } = event;
    runtime.publish(appendStreamOrUpdate(repo, record, type, data as unknown as Record<string, unknown>));
  }
}

/** 收尾：释放插件会话、等待子任务、落终态、交给组织服务定稿、收会话。 */
export async function shutdownRun(
  runtime: ExecutorRuntime,
  repo: RunsRepo,
  record: RunRecord,
  abort: AbortController,
  plugins: TaskPluginSession | undefined,
): Promise<void> {
  await plugins?.dispose();
  if (abort.signal.aborted)
    await Promise.allSettled(repo.children(record.id, record.tenantId).flatMap((child) => runtime.execution(child.id)?.promise ?? []));
  if (abort.signal.aborted && record.status !== 'completed') settleAborted(runtime, repo, record, abort);
  const terminal = repo.get(record.id, record.tenantId);
  if (
    terminal &&
    RUN_TERMINAL.has(terminal.status) &&
    (terminal.status === 'cancelled' || abort.signal.aborted || terminal.status === 'failed')
  )
    runtime.env.store.touchSession(record.sessionId);
  if (!abort.signal.aborted) abort.abort('run_finished');
}

function settleAborted(runtime: ExecutorRuntime, repo: RunsRepo, record: RunRecord, abort: AbortController): void {
  const deadlineExceeded = abort.signal.reason === 'deadline_exceeded';
  runtime.publish(
    repo.update(record, {
      status: statusAfterAbort(abort.signal.reason, runtime.isClosing()),
      ...(deadlineExceeded
        ? {
            error: '任务已超过用户设置的截止时间',
            problem: {
              code: 'DEADLINE_EXCEEDED',
              stage: 'execution',
              hint: '截止时间已过，已保存草稿仍可检查和下载；请发起新任务继续。',
            },
          }
        : {}),
    }),
  );
}
