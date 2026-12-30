/**
 * core/chat/agent-tool-invoke.ts —— 单次工具调用的执行器与审批挂起。
 *
 * 执行前检查在 agent-tool-preflight.ts；结果回填在 agent-tool-turn.ts。
 */
import { randomUUID } from 'node:crypto';
import { redactTraceValue } from './agent-runtime';
import { summarize, type ToolCallOutcome, type ToolCallSlot } from './agent-tool-preflight';
import { TaskStoppedError } from './provider-health';
import { assessToolApproval } from './tool-approval';
import { createToolBroker, forwardToolEvents } from './tool-broker';
import { ToolExecutor } from './tool-executor';
import type { AgentEvent, AgentHookCtx, KernelLike, StepHandle, ToolContext, ToolResult } from '../../kernel/plugin-api';

type Ready = Extract<ToolCallOutcome, { kind: 'ready' }>;
type Invoker = (approved: boolean, approvalId?: string) => AsyncGenerator<AgentEvent, ToolResult>;

function buildToolContext(kernel: KernelLike, input: ToolCallSlot, tStep: StepHandle): ToolContext {
  const { opts, traceId, turn, model, providerId, sandboxRoot, signal, meter } = input;
  const delegate = opts.delegate;
  const quota = kernel.tenantQuota;
  return {
    delegate: delegate ? (request, innerSignal) => delegate({ ...request, parentStepId: tStep.id }, innerSignal ?? opts.signal) : undefined,
    results: opts.toolJournal,
    runId: opts.runId,
    parentRunId: opts.parentRunId,
    authorization: opts.authorization,
    traceId,
    turn,
    sessionId: opts.sessionId,
    tenantId: opts.tenantId,
    ...(opts.principalRole ? { principal: { role: opts.principalRole } } : {}),
    stepId: tStep.id,
    sandboxRoot,
    quota: quota
      ? {
          assertWritable: (bytes) => quota.assertWritable(opts.tenantId ?? 'default', bytes),
          assertToolCall: () => quota.assertToolCall(opts.tenantId ?? 'default'),
          invalidate: () => quota.invalidate(opts.tenantId ?? 'default'),
        }
      : undefined,
    signal,
    cache: kernel.cache,
    trace: input.trace,
    model,
    providerId,
    remainingBudget: opts.availableBudget
      ? opts.availableBudget()
      : input.costBudget !== undefined
        ? Math.max(input.costBudget - meter.cost, 0)
        : undefined,
    runSignal: signal,
  };
}

function baseHook(input: ToolCallSlot): AgentHookCtx {
  return {
    traceId: input.traceId,
    turn: input.turn,
    model: input.model,
    history: input.history,
    systemPrompt: input.systemPrompt,
    tools: input.toolDefs,
    scratchpad: input.scratchpad,
    ...input.hookMeta,
  };
}

function makeInvoker(input: ToolCallSlot, ready: Ready, tctx: ToolContext, executor: ToolExecutor): Invoker {
  const { opts, traceId, turn, issuedAuthorizedTools, toolTimeout, pendingApprovals, toolIndex } = input;
  return (approved, approvalId) =>
    forwardToolEvents((emit) => {
      tctx.invoke = createToolBroker({
        tools: issuedAuthorizedTools.filter(
          (item) => !opts.resolveTools || opts.resolveTools().some((current) => current.name === item.name),
        ),
        caller: ready.tool,
        context: tctx,
        options: opts,
        key: ready.effectKey ?? `${opts.executionId ?? traceId}:${(opts.turnOffset ?? 0) + turn}:${toolIndex}`,
        board: pendingApprovals,
        timeoutMs: toolTimeout,
        assess: assessToolApproval,
        redact: redactTraceValue,
        emit,
        before: async (nested, nestedArgs) => {
          const hook: AgentHookCtx = { ...baseHook(input), tool: { name: nested.name, args: nestedArgs } };
          await input.emitHook('agent.before_tool', hook);
          return hook;
        },
        after: async (nested, nestedArgs, nestedResult) => {
          const hook: AgentHookCtx = { ...baseHook(input), tool: { name: nested.name, args: nestedArgs }, result: nestedResult };
          await input.emitHook('agent.after_tool', hook);
          return hook.result ?? nestedResult;
        },
      });
      executor.setEmit(emit);
      return executor.invoke(approved, approvalId);
    });
}

async function* awaitApproval(
  input: ToolCallSlot,
  ready: Ready,
  result: ToolResult,
  aStep: StepHandle,
  tStep: StepHandle,
): AsyncGenerator<AgentEvent, { approved: boolean; approvalId: string }> {
  const { opts, signal, pendingApprovals } = input;
  const approvalId = randomUUID();
  const summary = result.approvalSummary ?? result.error ?? '';
  const decision = signal?.aborted
    ? Promise.resolve(false)
    : new Promise<boolean>((resolve) => {
        let settled = false;
        const settle = (value: boolean) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        };
        const onAbort = () => {
          pendingApprovals.withdraw(approvalId);
          settle(false);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        pendingApprovals.register(
          approvalId,
          {
            name: ready.tool.name,
            summary,
            args: redactTraceValue(ready.rawArgs),
            sessionId: opts.sessionId,
            runId: opts.runId,
            parentRunId: opts.parentRunId,
            approvalSource: opts.approvalSource,
          },
          settle,
        );
      });
  yield { type: 'approval_required', approvalId, name: ready.tool.name, summary, args: redactTraceValue(ready.rawArgs) };
  const approved = await decision;
  if (signal?.aborted) {
    aStep.cancel();
    tStep.cancel({ sideEffectOutcome: 'not_started' });
    throw new TaskStoppedError('已停止');
  }
  if (approved) aStep.finish({ outputSummary: `已批准: ${ready.tool.name}` });
  else aStep.fail('用户拒绝或审批超时');
  return { approved, approvalId };
}

function resolveGate(
  input: ToolCallSlot,
  ready: Ready,
  tctx: ToolContext,
): { gate: ReturnType<typeof assessToolApproval>; policyAllowed?: boolean } {
  const { opts, traceId, turn } = input;
  const gate = assessToolApproval(ready.tool, ready.toolArgs, tctx);
  const unrestricted = opts.authorization?.approval === 'unrestricted';
  let policyAllowed = ready.policyApproved;
  if (
    !unrestricted &&
    opts.authorization?.readOnly &&
    !ready.tool.delegates &&
    ready.effectiveSideEffect !== 'none' &&
    ready.effectiveSideEffect !== 'read'
  ) {
    gate.needsApproval = true;
    gate.reason = '当前任务的写入和外部变更需要用户批准';
    policyAllowed = false;
  }
  if (!unrestricted && ready.forceApproval && !tctx.approved) {
    gate.needsApproval = true;
    gate.reason = ready.forceApprovalReason || gate.reason || `工具 ${ready.tool.name} 需要用户审批`;
  }
  if (gate.needsApproval && policyAllowed && !tctx.approved) {
    input.trace
      .startStep({ traceId, turn, type: 'system', name: 'policy-allow', parentId: opts.parentStepId })
      .finish({ outputSummary: `策略规则放行：${ready.tool.name} ${summarize(redactTraceValue(ready.toolArgs), 160)}` });
  }
  return { gate, policyAllowed };
}

function buildExecutor(input: ToolCallSlot, ready: Ready, tctx: ToolContext, policyAllowed?: boolean): ToolExecutor {
  const { opts } = input;
  return new ToolExecutor({
    tool: ready.tool,
    args: ready.toolArgs,
    context: tctx,
    runId: opts.runId,
    parentRunId: opts.parentRunId,
    acquireExecution: opts.acquireExecution,
    effectJournal: opts.effectJournal,
    onBeforeMutation: opts.onBeforeMutation,
    effectKey: ready.effectKey,
    effectStarted: ready.effectStarted,
    timeoutMs: input.toolTimeout,
    policyApproved: policyAllowed === true,
  });
}

export async function* runToolInvoke(kernel: KernelLike, input: ToolCallSlot, ready: Ready): AsyncGenerator<AgentEvent, ToolCallOutcome> {
  const { opts, traceId, turn } = input;
  const tStep = input.trace.startStep({
    traceId,
    turn,
    type: 'tool_call',
    name: ready.tool.name,
    inputSummary: summarize(redactTraceValue(ready.toolArgs)),
    parentId: opts.parentStepId,
    toolVersion: ready.tool.version,
    sideEffect: ready.effectiveSideEffect,
    ...(ready.tool.discovery?.pluginId ? { pluginId: ready.tool.discovery.pluginId } : {}),
  });
  const tctx = buildToolContext(kernel, input, tStep);
  const { gate, policyAllowed } = resolveGate(input, ready, tctx);
  const executor = buildExecutor(input, ready, tctx, policyAllowed);
  const invokeTool = makeInvoker(input, ready, tctx, executor);
  let result: ToolResult;
  if (gate.needsApproval && !tctx.approved && !policyAllowed) {
    result = {
      ok: false,
      needsApproval: true,
      approvalSummary: `${gate.reason}。参数: ${summarize(redactTraceValue(ready.toolArgs), 200)}`,
    };
  } else {
    result = yield* invokeTool(false);
  }
  if (!result.ok && result.needsApproval) {
    const aStep = input.trace.startStep({
      traceId,
      turn,
      type: 'system',
      name: 'approval',
      inputSummary: `等待用户审批: ${ready.tool.name} ${summarize(redactTraceValue(ready.rawArgs))}`,
      parentId: opts.parentStepId,
    });
    const approval = yield* awaitApproval(input, ready, result, aStep, tStep);
    if (approval.approved) {
      result = yield* invokeTool(true, approval.approvalId);
    } else {
      tStep.cancel();
      result = { ok: false, error: '用户拒绝了该操作', governed: true };
    }
  }
  return {
    kind: 'executed',
    tool: ready.tool,
    toolArgs: ready.toolArgs,
    result,
    resultId: ready.resultId,
    effectKey: ready.effectKey,
    effectiveSideEffect: ready.effectiveSideEffect,
    tStep,
    executor,
    ...(ready.argsRepaired?.length ? { argsRepaired: ready.argsRepaired } : {}),
  };
}
