/**
 * agent-model-failure.ts —— 模型阶段整体失败（所有 provider 耗尽 / 中止 / 上下文容量）的收尾。
 * 从 AgentRunner.callModelTurn 的 catch 抽出：错误分类、trace、入库、断点与 error 事件顺序不变。
 */
import type { AgentEvent, AgentHookCtx, LLMMessage, ProviderDef, RunOptions, StepHandle, ToolDef } from '../../kernel/plugin-api';
import { capabilityConflicts, classifyError, enabledToolNames, releasedToolNames, selectedCapabilityNames } from './agent-runtime';
import { isAbortError, TaskStoppedError } from './provider-health';
import type { RunMeter, RunStats } from './agent-support';

export interface ModelFailureInput {
  opts: RunOptions;
  traceId: string;
  turn: number;
  model: string;
  history: LLMMessage[];
  systemPrompt: string;
  toolDefs: ToolDef[];
  scratchpad: Record<string, unknown>;
  hookMeta: { sandboxRoot: string; runId?: string; sessionId?: string; tenantId?: string };
  emitHook: (event: string, ctx: AgentHookCtx) => Promise<void>;
  step: StepHandle;
  activeProvider: ProviderDef;
  activeModel: string;
  syncHistory: () => void;
  runStats: RunStats;
  restoredCost: number;
  meter: RunMeter;
  error: unknown;
}

export async function* handleModelFailure(input: ModelFailureInput): AsyncGenerator<AgentEvent, { kind: 'terminated' }> {
  const opts = input.opts;
  const signal = opts.signal;
  const aborted = signal?.aborted === true || input.error instanceof TaskStoppedError || isAbortError(input.error);
  const classified = classifyError(input.error);
  const errMsg = aborted ? '已停止' : input.error instanceof Error ? input.error.message : String(input.error);
  await input.emitHook('agent.on_error', {
    traceId: input.traceId,
    turn: input.turn,
    model: input.model,
    history: input.history,
    systemPrompt: input.systemPrompt,
    tools: input.toolDefs,
    scratchpad: input.scratchpad,
    error: errMsg,
    ...input.hookMeta,
  });
  if (aborted) input.step.cancel();
  else
    input.step.fail(errMsg, {
      name: `${input.activeProvider.id}/${input.activeModel}`,
      errorCategory: classified.category,
      errorCode: classified.code,
      retryable: classified.retryable,
      retryDelayMs: classified.retryDelayMs,
    });
  // 已发送序列仍同步入库（失败中断也不丢已观察的上下文；下 run 从这里继续能命中前缀）
  input.syncHistory();
  const errorKind = aborted
    ? 'aborted'
    : classified.category === 'auth' ||
        classified.category === 'parameter' ||
        classified.category === 'business' ||
        classified.category === 'transient'
      ? classified.category
      : 'upstream';
  await opts.onCheckpoint?.((opts.turnOffset ?? 0) + input.turn, input.history, {
    toolResults: input.runStats.toolResults,
    costUsd: input.restoredCost + input.meter.cost,
    enabledTools: enabledToolNames(input.toolDefs),
    releasedTools: releasedToolNames(input.toolDefs),
    selectedCapabilities: selectedCapabilityNames(input.toolDefs),
    capabilityConflicts: capabilityConflicts(input.toolDefs),
  });
  yield { type: 'error', error: errMsg, kind: errorKind, code: aborted ? 'ABORTED' : classified.code, stage: 'model' };
  return { kind: 'terminated' };
}
