// server/run/executor-support.ts —— executeRun 的纯装配助手（ADR 0008 后续拆分）
// 只承接从 executeRun 抽出的闭包与回调工厂，语句顺序与语义与拆分前一致。
import type { LLMMessage } from '../../kernel/types';
import type { RunCheckpoint, RunEvent, RunRecord } from '../../kernel/run';
import type { AgentEvent } from '../../kernel/loop';
import type { TaskPluginSession } from '../../kernel/task-plugins';
import type { RunAccount } from './usage';
import type { ExecutorRuntime } from './executor';
import { terminalStatus } from './state';
import { maxTurnsOf, modeOfRecord, toolAllowedByMode } from '../host/adapters/chat';

type RunRepo = ExecutorRuntime['env']['store']['runs'];
type RunOptions = ReturnType<ExecutorRuntime['env']['prepare']>;
type TakeMessagesFn = NonNullable<RunOptions['takeMessages']>;
type CheckpointFn = NonNullable<RunOptions['onCheckpoint']>;

/** 恢复时把已交付的子任务回执并入上下文，避免重复分工。 */
export function mergeChildReceipts(options: RunOptions, children: RunRecord[], repo: RunRepo, record: RunRecord): void {
  if (!children.length) return;
  options.contextMessages = [
    ...(options.contextMessages ?? []),
    {
      role: 'user',
      content: `恢复时已存在的分工回执，请沿用已交付结果：\n${JSON.stringify(
        children.map((child) => ({
          runId: child.id,
          objective: child.objective,
          status: child.status,
          answer: child.answer?.slice(0, 4000),
          error: child.error,
          artifacts: repo.artifacts(child.id).map((asset) => asset.ref),
        })),
      )}`,
      context: { id: `child-receipts:${record.id}`, source: 'parent_agent', scope: 'run', trust: 'reference', retention: 'required' },
    },
  ];
}

/** 自动化运行专用工具只允许出现在 automation origin 的 Run 中，避免普通聊天暴露投递提议面。 */
function toolVisibleForRun(tool: { name: string }, run: RunRecord): boolean {
  return tool.name !== 'report_delivery' || run.origin?.kind === 'automation';
}

/** 工具集在每次调用时按最新 Run 的 toolNames 与组织授权重算。 */
export function resolveToolsFor(runtime: ExecutorRuntime, repo: RunRepo, record: RunRecord, options: RunOptions) {
  return () => {
    const current = repo.get(record.id, record.tenantId) ?? record;
    const mode = modeOfRecord(current);
    const allowed = current.toolNames ? new Set(current.toolNames) : undefined;
    return (runtime.env.tools?.() ?? options.tools ?? []).filter(
      (tool) => toolAllowedByMode(mode, tool) && (!allowed || allowed.has(tool.name)) && toolVisibleForRun(tool, current),
    );
  };
}

/** 插件会话接管工具解析与能力边界。 */
export function overlayPluginSession(
  runtime: ExecutorRuntime,
  repo: RunRepo,
  record: RunRecord,
  options: RunOptions,
  plugins: TaskPluginSession,
): void {
  const base = options.tools ?? runtime.env.tools?.() ?? [];
  const session = plugins;
  const resolveBase = options.resolveTools ?? (() => base);
  options.resolveTools = () => {
    const current = repo.get(record.id, record.tenantId) ?? record;
    const mode = modeOfRecord(current);
    const allowed = current.toolNames ? new Set(current.toolNames) : undefined;
    const denyPluginAdmin = mode.id !== 'full' ? ['create_plugin', 'plugin_status', 'enable_plugin', 'disable_plugin'] : [];
    const merged = [
      ...resolveBase().filter((tool) => !denyPluginAdmin.includes(tool.name)),
      ...session.tools().filter((tool) => toolAllowedByMode(mode, tool) && (!allowed || allowed.has(tool.name))),
    ];
    const seen = new Set<string>();
    return merged.filter((tool) => {
      if (seen.has(tool.name)) return false;
      if (!toolVisibleForRun(tool, current)) return false;
      seen.add(tool.name);
      return true;
    });
  };
  options.tools = options.resolveTools();
  options.scopedCapabilities = (kind) => session.capabilities(kind);
  options.scopedBus = session.bus;
  options.capabilityRevision = () => session.revision();
  options.capabilityBoundary = () => session.boundary();
}

/** 历史裁剪：去掉运行时系统消息与已被当成上下文注入的消息，避免重复。 */
export function modelHistoryOf(options: RunOptions): (history: LLMMessage[]) => LLMMessage[] {
  const contextIds = new Set((options.contextMessages ?? []).flatMap((message) => (message.context?.id ? [message.context.id] : [])));
  return (history: LLMMessage[]) =>
    [...history].filter(
      (message) =>
        !(
          message.role === 'system' &&
          message.context?.id === 'runtime' &&
          message.context.source === 'runtime' &&
          message.context.trust === 'core'
        ) &&
        (!message.context?.id || !contextIds.has(message.context.id)),
    );
}

/** takeMessages：把用户补充消息落库、发事件，并转成下一轮上下文。 */
export function takeMessagesHandler(
  runtime: ExecutorRuntime,
  repo: RunRepo,
  record: RunRecord,
  modelHistory: (history: LLMMessage[]) => LLMMessage[],
  cp: RunCheckpoint,
): TakeMessagesFn {
  return (history: LLMMessage[], turn: number) => {
    const current: RunCheckpoint = {
      history: modelHistory(history),
      turn: cp.turn + turn,
      costUsd: record.cost,
      toolResults: repo.checkpoint(record.id)?.toolResults ?? [],
      enabledTools: repo.checkpoint(record.id)?.enabledTools,
      releasedTools: repo.checkpoint(record.id)?.releasedTools,
      selectedCapabilities: repo.checkpoint(record.id)?.selectedCapabilities,
      capabilityConflicts: repo.checkpoint(record.id)?.capabilityConflicts,
    };
    const events: RunEvent[] = [];
    const delivered = repo.transaction(() => {
      const messages = repo.deliverMessages(record.id, current);
      for (const message of messages) {
        runtime.env.store.addMessage({ sessionId: record.sessionId, role: 'user', content: message.content, traceId: record.id });
        events.push(repo.append(record.id, 'message_delivered', { id: message.id }));
      }
      return messages;
    });
    events.forEach((event) => {
      runtime.publish(event);
    });
    return delivered.map((message) => ({
      role: 'user',
      content: message.content,
      context: { id: message.id, source: 'user-supplement', scope: 'run', trust: 'user', retention: 'required' },
    }));
  };
}

type CheckpointMeta = Pick<RunCheckpoint, 'enabledTools' | 'releasedTools' | 'selectedCapabilities' | 'capabilityConflicts'>;

function checkpointMetaOf(checkpoint: Partial<CheckpointMeta> | undefined): CheckpointMeta {
  return {
    enabledTools: checkpoint?.enabledTools,
    releasedTools: checkpoint?.releasedTools,
    selectedCapabilities: checkpoint?.selectedCapabilities,
    capabilityConflicts: checkpoint?.capabilityConflicts,
  };
}

/** onCheckpoint：落检查点并按需记录能力解析。复用闭包内的上一检查点元数据，避免每次保存 4 次全量 SELECT/parse。 */
export function checkpointHandler(
  repo: RunRepo,
  record: RunRecord,
  modelHistory: (history: LLMMessage[]) => LLMMessage[],
  account: RunAccount,
  initialCheckpoint?: RunCheckpoint,
): CheckpointFn {
  let cachedMeta: CheckpointMeta | undefined = initialCheckpoint ? checkpointMetaOf(initialCheckpoint) : undefined;
  return (turn, history, evidence, step) => {
    if (!cachedMeta) cachedMeta = checkpointMetaOf(repo.checkpoint(record.id));
    const checkpoint: RunCheckpoint = {
      history: modelHistory(history),
      turn: step?.phase === 'tool_pending' ? turn - 1 : turn,
      costUsd: account.managed ? record.cost : (evidence?.costUsd ?? record.cost),
      toolResults: evidence?.toolResults ?? [],
      enabledTools: evidence?.enabledTools ?? cachedMeta.enabledTools,
      releasedTools: evidence?.releasedTools ?? cachedMeta.releasedTools,
      selectedCapabilities: evidence?.selectedCapabilities ?? cachedMeta.selectedCapabilities,
      capabilityConflicts: evidence?.capabilityConflicts ?? cachedMeta.capabilityConflicts,
      pending: step?.phase === 'tool_pending',
      pendingTool: step?.phase === 'tool_pending' ? step.pendingTool : undefined,
    };
    repo.saveCheckpoint(record.id, checkpoint);
    cachedMeta = checkpointMetaOf(checkpoint);
    if (evidence?.selectedCapabilities?.length) {
      const resolution = {
        selected: evidence.selectedCapabilities,
        tools: evidence.enabledTools ?? [],
        reason: 'agent_enabled_capability',
        conflicts: evidence.capabilityConflicts ?? [],
      };
      if (JSON.stringify(record.capabilityResolution) !== JSON.stringify(resolution))
        repo.update(record, { capabilityResolution: resolution }, 'capability_resolution', resolution);
    }
  };
}

/** 循环结束后的终态结算：预算/轮数耗尽与正常完成共用一条事务。 */
export function finishRun(
  runtime: ExecutorRuntime,
  repo: RunRepo,
  record: RunRecord,
  options: RunOptions,
  completed: boolean,
  forcedFinal = false,
): void {
  // 被迫收尾不是「轮数耗尽失败」：它仍有可续跑的答复与检查点，按 interrupted 保留恢复语义。
  const exhausted =
    !forcedFinal && (repo.checkpoint(record.id)?.turn ?? -1) + 1 >= (record.maxTurns ?? options.maxTurns ?? maxTurnsOf(record));
  const terminal = repo.transaction(() => {
    const state = repo.update(record, { status: terminalStatus({ completed, exhausted }) });
    return state;
  });
  runtime.publish(terminal);
}

/** 从验收结果提取缺口；没有验收结果时不算缺口（由 forcedFinal / completed 决定语义）。 */
function verificationGaps(verification: { type?: string; checks?: { ok: boolean; reason: string }[] } | undefined): string[] {
  if (verification?.type !== 'task_failed' && verification?.type !== 'task_partial') return [];
  const failed = verification.checks?.filter((check) => !check.ok).map((check) => check.reason) ?? [];
  return failed.length ? failed : ['任务验收未通过'];
}

function missingFinalDocument(repo: RunRepo, record: RunRecord): boolean {
  // Only explicit final-delivery requests that have produced draft artifacts need this check.
  const finalRequest =
    /(?:交付|提交|提供|导出)\s*(?:最终|正式)\s*(?:的\s*)?(?:文件|文档)|\b(?:deliver|export|provide)\s+(?:the\s+)?final\s+(?:file|document)\b/gi;
  const requested = Array.from(record.objective.matchAll(finalRequest)).some((match) => {
    const before = record.objective.slice(Math.max(0, match.index - 20), match.index);
    return !/(?:不要|无须|无需|不必|不用|未|禁止|do not|don't|never|not to)\s*$/i.test(before);
  });
  if (!requested) return false;
  const artifacts = repo.artifacts(record.id);
  return (
    artifacts.some((item) => item.metadata?.status === 'draft' && item.metadata.draftId) &&
    !artifacts.some((item) => item.metadata?.status === 'final')
  );
}

/** 未完成交付的错误语义：被迫收尾可续跑，验收缺口则是交付不完整。 */
function deliveryFailure(gaps: string[], forcedFinal: boolean): { error: string; code: string; stage: string; hint: string } {
  if (!forcedFinal) {
    const error = [...new Set(gaps)].join('；');
    return { error, code: 'DELIVERY_INCOMPLETE', stage: 'verification', hint: error };
  }
  const error = gaps.length ? [...new Set(gaps)].join('；') : '任务在最后一轮被强制收尾，未通过验收，可继续。';
  return { error, code: 'FORCED_FINAL', stage: 'execution', hint: '最后一轮工具已禁用，答复与检查点已保留，可继续任务。' };
}

/** assistant_done 的交付判定：空交付、验收缺口、用量结算与最终消息落库。 */
export function settleAssistantDone(
  runtime: ExecutorRuntime,
  repo: RunRepo,
  record: RunRecord,
  account: RunAccount,
  event: Extract<AgentEvent, { type: 'assistant_done' }>,
  reasoning: string,
  view?: unknown,
): 'empty' | { completed: boolean; forcedFinal?: boolean } {
  if (!event.content.trim()) {
    record.error = '模型未返回有效交付，任务可恢复。';
    record.problem = { code: 'EMPTY_RESPONSE', stage: 'model', hint: '工具事实与检查点已保留，可继续任务。' };
    runtime.publish(
      repo.update(record, { error: record.error, problem: record.problem }, 'error', {
        error: record.error,
        code: 'EMPTY_RESPONSE',
      }),
    );
    return 'empty';
  }
  const verification = record.verification as { type?: string; checks?: { ok: boolean; reason: string }[] } | undefined;
  const gaps = verificationGaps(verification);
  if (missingFinalDocument(repo, record)) gaps.push('草稿已保存，最终文件尚未发布。可继续任务完成交付。');
  // 最后一轮禁工具是为了保「必有答复」，不是把没干完的活洗成完成：只有验收真的通过才算完成。
  const verified = verification?.type === 'task_verified';
  const forcedFinal = event.forcedFinal === true && !verified;
  const completed = gaps.length === 0 && !forcedFinal;
  const patch = account.managed
    ? { cost: record.cost, tokensIn: record.tokensIn, tokensOut: record.tokensOut }
    : account.patch(event.cost, event.usage.input, event.usage.output);
  const persisted = repo.transaction(() => {
    if (!record.parentId)
      runtime.env.store.addMessage({
        sessionId: record.sessionId,
        role: 'assistant',
        content: event.content,
        reasoning: event.reasoning || reasoning,
        traceId: record.id,
        ...(view !== undefined ? { view } : {}),
      });
    const payload = { ...event, cost: patch.cost, usage: { input: patch.tokensIn, output: patch.tokensOut } };
    if (completed) return account.account({ answer: event.content, ...patch }, 'done', payload);
    const failure = deliveryFailure(gaps, forcedFinal);
    return account.account(
      { answer: event.content, ...patch, error: failure.error, problem: { code: failure.code, stage: failure.stage, hint: failure.hint } },
      'error',
      { ...payload, error: failure.error, code: failure.code },
    );
  });
  account.publishUsage(persisted);
  return { completed, forcedFinal };
}

/** error 事件：记录问题描述；上游错误保留续跑语义，由用户决定是否重试。 */
export function applyErrorEvent(record: RunRecord, event: Extract<AgentEvent, { type: 'error' }>): void {
  record.error = event.error;
  record.problem = {
    code: event.code ?? (event.kind ?? 'upstream').toUpperCase(),
    stage: event.stage ?? 'execution',
    hint: '已保存的草稿可检查和下载；继续任务前会检查版本、权限、截止时间和剩余额度。',
  };
}
