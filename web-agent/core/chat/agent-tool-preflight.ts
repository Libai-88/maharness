/**
 * core/chat/agent-tool-preflight.ts —— 单次工具调用的执行前检查。
 *
 * 工具查找 → 策略钩子/权限/参数校验 → 副作用账本 → 待执行断点。
 * 执行器与审批在 agent-tool-invoke.ts，结果回填在 agent-tool-turn.ts。
 */
import { createHash } from 'node:crypto';
import {
  capabilityConflicts,
  effectiveToolSideEffect,
  enabledToolNames,
  redactTraceValue,
  releasedToolNames,
  selectedCapabilityNames,
  shouldJournalToolEffect,
  toolSideEffectLabel,
} from './agent-runtime';
import { permissionDenied, resolveTool, type ResolvedToolCall } from './agent-tool-resolve';
import { invalidArgumentMessage, normalizeToolArgs } from './agent-tool-args';
import { toolArgsFailureCode } from './tool-args-normalize';
import type { RunMeter, RunStats } from './agent-support';
import type { ApprovalBoard } from './approvals';
import type { ToolExecutor } from './tool-executor';
import type {
  AgentEvent,
  AgentHookCtx,
  LLMMessage,
  RunOptions,
  StepHandle,
  ToolCall,
  ToolDef,
  ToolResult,
  ToolSideEffect,
  TraceLike,
} from '../../kernel/plugin-api';

/** Trace/日志用摘要：先按凭据键脱敏再截断。 */
export function summarize(v: unknown, max = 300): string {
  let s: string;
  try {
    s = typeof v === 'string' ? v : (JSON.stringify(redactTraceValue(v)) ?? String(v));
  } catch {
    s = String(v);
  }
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export interface ToolCallInput {
  opts: RunOptions;
  traceId: string;
  turn: number;
  model: string;
  providerId: string;
  history: LLMMessage[];
  systemPrompt: string;
  toolDefs: ToolDef[];
  issuedTools: ToolDef[];
  issuedAuthorizedTools: ToolDef[];
  scratchpad: Record<string, unknown>;
  hookMeta: Pick<AgentHookCtx, 'sandboxRoot' | 'runId' | 'sessionId' | 'tenantId'>;
  sandboxRoot: string;
  toolTimeout: number;
  signal?: AbortSignal;
  meter: RunMeter;
  runStats: RunStats;
  restoredCost: number;
  costBudget?: number;
  trace: TraceLike;
  emitHook: (event: string, ctx: AgentHookCtx) => Promise<void>;
  noteToolCall: (name: string, ok: boolean, governed?: boolean) => void;
  pendingApprovals: ApprovalBoard;
}

/** 单次调用上下文：在共享环境上补当前 tool_call 与序号。 */
export interface ToolCallSlot extends ToolCallInput {
  tc: ToolCall;
  toolIndex: number;
}

interface ToolBase {
  tool: ToolDef;
  args: unknown;
  toolArgs: unknown;
  resultId: string;
  effectiveSideEffect: ToolSideEffect;
  /** 通过 manage_tools({action:'call'}) 解包而来：权限校验改看授权表 + catalog enabled。 */
  viaManageTools?: boolean;
  policyApproved?: boolean;
  forceApproval?: boolean;
  forceApprovalReason?: string;
  argsRepaired?: string[];
}

export type ToolCallOutcome =
  | { kind: 'skip' }
  | { kind: 'effect-unknown'; error: string }
  | {
      kind: 'ready';
      tool: ToolDef;
      toolArgs: unknown;
      rawArgs: unknown;
      resultId: string;
      effectKey?: string;
      effectiveSideEffect: ToolSideEffect;
      managedDelegation: boolean;
      effectStarted: boolean;
      argsRepaired?: string[];
      policyApproved?: boolean;
      forceApproval?: boolean;
      forceApprovalReason?: string;
    }
  | {
      kind: 'executed';
      tool: ToolDef;
      toolArgs: unknown;
      result: ToolResult;
      resultId: string;
      effectKey?: string;
      effectiveSideEffect: ToolSideEffect;
      tStep: StepHandle;
      executor: ToolExecutor;
      argsRepaired?: string[];
    };

type BaseOutcome = { kind: 'skip' } | { kind: 'base'; base: ToolBase };

async function* announceTool(input: ToolCallSlot, resolved: ResolvedToolCall): AsyncGenerator<AgentEvent, BaseOutcome> {
  const { opts, history, noteToolCall, tc } = input;
  const { tool, resultId } = resolved;
  const displayName = resolved.displayName ?? tool?.name ?? tc.function.name;
  const args = normalizeToolArgs(tool, resolved.args);
  opts.toolJournal?.start(
    resultId,
    displayName,
    summarize(redactTraceValue(args)),
    tool ? { version: tool.version, sideEffect: toolSideEffectLabel(tool, args) } : undefined,
  );
  if (tc.id && tc.id !== resultId) opts.toolJournal?.alias?.(tc.id, resultId);
  if (resolved.error) {
    const failure = { code: resolved.error.code, retryable: false, outcome: 'not_started' as const };
    opts.toolJournal?.finish(resultId, { ok: false, error: resolved.error.message, failure });
    noteToolCall(displayName, false);
    history.push({
      role: 'tool',
      tool_call_id: tc.id,
      content: JSON.stringify({ ok: false, error: resolved.error.message, failure }),
    });
    yield { type: 'tool_result', id: tc.id, name: displayName, summary: resolved.error.message, ok: false };
    return { kind: 'skip' };
  }
  if (!tool) {
    const missMsg = `工具不存在: ${tc.function.name}`;
    opts.toolJournal?.finish(resultId, {
      ok: false,
      error: missMsg,
      failure: { code: 'TOOL_NOT_FOUND', retryable: false, outcome: 'not_started' },
    });
    noteToolCall(tc.function.name, false);
    history.push({ role: 'tool', tool_call_id: tc.id, content: missMsg });
    yield { type: 'tool_result', id: tc.id, name: tc.function.name, summary: `我没找到「${tc.function.name}」这个工具`, ok: false };
    return { kind: 'skip' };
  }
  yield { type: 'tool_start', id: tc.id, name: tool.name, args: redactTraceValue(args) };
  return {
    kind: 'base',
    base: {
      tool,
      args,
      toolArgs: args,
      resultId,
      effectiveSideEffect: effectiveToolSideEffect(tool, args),
      ...(resolved.viaManageTools ? { viaManageTools: true } : {}),
      ...(resolved.argsRepaired?.length ? { argsRepaired: resolved.argsRepaired } : {}),
    },
  };
}

async function* invalidArguments(
  input: ToolCallSlot,
  tool: ToolDef,
  toolArgs: unknown,
  argsError: string,
  resultId: string,
): AsyncGenerator<AgentEvent, BaseOutcome> {
  const { opts, traceId, turn, history, noteToolCall, runStats } = input;
  const failure = { code: toolArgsFailureCode(argsError), retryable: false, outcome: 'not_started' as const };
  opts.toolJournal?.finish(resultId, { ok: false, error: argsError, failure });
  input.trace
    .startStep({ traceId, turn, type: 'system', name: 'tool-args-invalid', parentId: opts.parentStepId })
    .fail(argsError, { outputSummary: summarize(redactTraceValue(toolArgs)), errorCode: failure.code });
  noteToolCall(tool.name, false);
  runStats.toolResults.push({ name: tool.name, ok: false });
  history.push({
    role: 'tool',
    tool_call_id: input.tc.id,
    content: JSON.stringify({
      ok: false,
      error: argsError,
      kind: 'invalid_arguments',
      failure,
      action: '按错误字段提交完整有效参数；长内容可分段保存草稿。',
    }),
  });
  yield { type: 'tool_result', id: input.tc.id, name: tool.name, summary: argsError, ok: false };
  return { kind: 'skip' };
}

async function* checkPolicy(input: ToolCallSlot, base: ToolBase, argsError: string | null): AsyncGenerator<AgentEvent, BaseOutcome> {
  const { opts, traceId, turn, model, history, systemPrompt, toolDefs, scratchpad, hookMeta, emitHook, tc } = input;
  const { tool, args, resultId } = base;
  const toolCtx: AgentHookCtx = {
    traceId,
    turn,
    model,
    history,
    systemPrompt,
    tools: toolDefs,
    scratchpad,
    tool: { name: tool.name, args },
    ...hookMeta,
  };
  await emitHook('agent.before_tool', toolCtx);
  if (toolCtx.blocked) {
    const reason = toolCtx.blockReason ?? '已被策略拦截';
    opts.toolJournal?.finish(resultId, {
      ok: false,
      error: reason,
      failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' },
    });
    history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: reason }) });
    yield { type: 'tool_result', id: tc.id, name: tool.name, summary: reason, ok: false };
    return { kind: 'skip' };
  }
  const toolArgs = toolCtx.tool?.args ?? args;
  const effectiveSideEffect = effectiveToolSideEffect(tool, toolArgs);
  if (permissionDenied(input, tool, effectiveSideEffect, base.viaManageTools)) {
    const result: ToolResult = {
      ok: false,
      error: '当前用户无权执行此操作',
      failure: { code: 'TOOL_PERMISSION', retryable: false, outcome: 'not_started' },
    };
    opts.toolJournal?.finish(resultId, result);
    history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) });
    yield { type: 'tool_result', id: tc.id, name: tool.name, summary: result.error ?? '当前用户无权执行此操作', ok: false };
    return { kind: 'skip' };
  }
  const schemaError = invalidArgumentMessage(tool, toolArgs, argsError);
  const invalid =
    schemaError && base.viaManageTools ? `${schemaError}；请检查 manage_tools call 的 arguments 是否匹配目标工具参数契约` : schemaError;
  if (invalid) return yield* invalidArguments(input, tool, toolArgs, invalid, resultId);
  return {
    kind: 'base',
    base: {
      ...base,
      toolArgs,
      effectiveSideEffect,
      policyApproved: toolCtx.policyApproved,
      forceApproval: toolCtx.forceApproval,
      forceApprovalReason: toolCtx.forceApprovalReason,
    },
  };
}

function claimEffect(input: ToolCallSlot, tool: ToolDef, toolArgs: unknown) {
  const { opts, turn, toolIndex } = input;
  const managedDelegation = !!(opts.delegate && tool.delegates && ['run_parallel', 'run_subagent', 'run_review'].includes(tool.name));
  const effectKey =
    opts.executionId && !managedDelegation && shouldJournalToolEffect(tool, toolArgs)
      ? `${(opts.turnOffset ?? 0) + turn}:${toolIndex}:${tool.name}:${createHash('sha256')
          .update(JSON.stringify(toolArgs ?? null))
          .digest('hex')
          .slice(0, 16)}`
      : undefined;
  const journalClaim =
    effectKey && opts.effectJournal
      ? opts.effectJournal.peek
        ? opts.effectJournal.peek(effectKey)
        : opts.effectJournal.claim(effectKey)
      : undefined;
  return {
    managedDelegation,
    effectKey,
    journalClaim,
    effectStarted: !!effectKey && !!opts.effectJournal && !opts.effectJournal.peek && journalClaim?.state === 'new',
  };
}

function replayResult(input: ToolCallSlot, tool: ToolDef, result: ToolResult): AgentEvent {
  input.noteToolCall(tool.name, !!result.ok, !!result.governed);
  input.runStats.toolResults.push({
    name: tool.name,
    ok: !!result.ok,
    ...(result.evidence?.length ? { evidence: result.evidence } : {}),
  });
  const replayCost = (result.data as { subagentCost?: { cost?: number; tokensIn?: number; tokensOut?: number } } | undefined)?.subagentCost;
  if (!input.opts.runId && replayCost && Number.isFinite(replayCost.cost)) {
    input.meter.cost += replayCost.cost ?? 0;
    input.meter.input += replayCost.tokensIn ?? 0;
    input.meter.output += replayCost.tokensOut ?? 0;
  }
  input.history.push({ role: 'tool', tool_call_id: input.tc.id, content: JSON.stringify(result) });
  return {
    type: 'tool_result',
    id: input.tc.id,
    name: tool.name,
    summary: `${summarize(result)}（从恢复账本回放）`,
    ok: !!result.ok,
    ...(result.evidence?.length ? { evidence: result.evidence } : {}),
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
  };
}

async function* replayOrBlock(
  input: ToolCallSlot,
  base: ToolBase,
  claim: ReturnType<typeof claimEffect>,
): AsyncGenerator<AgentEvent, ToolCallOutcome | null> {
  const { journalClaim, effectKey } = claim;
  if (journalClaim?.state === 'done' && journalClaim.result) {
    input.opts.toolJournal?.finish(base.resultId, journalClaim.result);
    yield replayResult(input, base.tool, journalClaim.result);
    return { kind: 'skip' };
  }
  if (journalClaim?.state === 'pending') {
    const error = `工具 ${base.tool.name} 的上次执行结果未知，已阻止自动重放；请核对副作用后发起新任务`;
    input.trace
      .startStep({
        traceId: input.traceId,
        turn: input.turn,
        type: 'system',
        name: 'effect-recovery-blocked',
        parentId: input.opts.parentStepId,
      })
      .fail(error, { errorCode: 'EFFECT_OUTCOME_UNKNOWN', outputSummary: effectKey });
    return { kind: 'effect-unknown', error };
  }
  return null;
}

function writePendingCheckpoint(input: ToolCallSlot, base: ToolBase, claim: ReturnType<typeof claimEffect>): void {
  const { opts, turn, toolDefs, meter, runStats, history, tc, restoredCost } = input;
  opts.onCheckpoint?.(
    (opts.turnOffset ?? 0) + turn,
    [...history],
    {
      toolResults: runStats.toolResults.map((result) => ({ ...result })),
      costUsd: restoredCost + meter.cost,
      enabledTools: enabledToolNames(toolDefs),
      releasedTools: releasedToolNames(toolDefs),
      selectedCapabilities: selectedCapabilityNames(toolDefs),
      capabilityConflicts: capabilityConflicts(toolDefs),
    },
    {
      phase: 'tool_pending',
      pendingTool: {
        name: base.tool.name,
        toolCallId: tc.id,
        effectKey: claim.effectKey,
        resultId: base.resultId,
        sideEffect: claim.managedDelegation ? 'none' : toolSideEffectLabel(base.tool, base.toolArgs),
        argsPreview: summarize(redactTraceValue(base.toolArgs), 160),
      },
    },
  );
}

export async function* runToolPreflight(input: ToolCallSlot): AsyncGenerator<AgentEvent, ToolCallOutcome> {
  const resolved = resolveTool(input);
  const announced = yield* announceTool(input, resolved);
  if (announced.kind !== 'base') return announced;
  const checked = yield* checkPolicy(input, announced.base, resolved.argsError);
  if (checked.kind !== 'base') return checked;

  const claim = claimEffect(input, checked.base.tool, checked.base.toolArgs);
  const replayed = yield* replayOrBlock(input, checked.base, claim);
  if (replayed) return replayed;
  writePendingCheckpoint(input, checked.base, claim);

  return {
    kind: 'ready',
    tool: checked.base.tool,
    toolArgs: checked.base.toolArgs,
    rawArgs: checked.base.args,
    resultId: checked.base.resultId,
    effectKey: claim.effectKey,
    effectiveSideEffect: checked.base.effectiveSideEffect,
    managedDelegation: claim.managedDelegation,
    effectStarted: claim.effectStarted,
    ...(checked.base.argsRepaired?.length ? { argsRepaired: checked.base.argsRepaired } : {}),
    policyApproved: checked.base.policyApproved,
    forceApproval: checked.base.forceApproval,
    forceApprovalReason: checked.base.forceApprovalReason,
  };
}
