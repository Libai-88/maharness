/**
 * core/chat/agent-run-loop.ts —— run() 主 turn 循环阶段编排（guard / 上下文 / 模型轮 / 无工具收尾 / 工具执行 / handoff 与 checkpoint）
 * 业务语句自原 AgentRunner.run 主循环体语句边界切分，控制流用显式状态标记等价映射。
 */
import {
  capabilityConflicts,
  classifyTask,
  enabledToolNames,
  releasedToolNames,
  selectedCapabilityNames,
  setModelCallTurn,
} from './agent-runtime';
import { finishWithoutTools } from './agent-no-tool';
import { prepareTurnContext } from './agent-context';
import { runToolTurn } from './agent-tool-turn';
import { guardTurn } from './agent-turn-guard';
import type { AgentEvent } from '../../kernel/plugin-api';
import { stripThinking } from './agent-support';
import { annotateToolDef } from './agent-run-helpers';
import { runModelTurn } from './agent-model-turn';
import type { RunSession } from './agent-run-session';
async function* turnPrepPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, 'next' | 'return'> {
  const {
    opts,
    catalogSync,
    toolDefs,
    scopedTrace,
    history,
    turnOpts,
    traceId,
    meter,
    costBudget,
    deadlineAt,
    emitFinish,
    provider,
    model,
    signal,
    systemPrompt,
    scratchpad,
    hookMeta,
    sync,
    cacheScope,
    emitHook,
    syncHistory,
  } = s;
  await opts.capabilityBoundary?.();
  catalogSync.refresh(toolDefs, turn);
  setModelCallTurn((opts.turnOffset ?? 0) + turn);
  if (
    yield* guardTurn({ kernel: s.host.kernel, opts, traceId, turn, q: s.q, meter, costBudget, deadlineAt, trace: scopedTrace, emitFinish })
  )
    return 'return';
  history.push(...(opts.takeMessages?.(history, turn) ?? []));
  const contextTurn = yield* prepareTurnContext(s.host.kernel, {
    opts: turnOpts,
    provider,
    model,
    traceId,
    signal,
    turn,
    history,
    systemPrompt,
    toolDefs,
    scratchpad,
    hookMeta,
    meter,
    sync,
    trace: scopedTrace,
    cacheScope,
    emitHook,
    syncHistory,
    emitFinish,
  });
  if (contextTurn.kind === 'cached') return 'return';
  s.llmCtx = contextTurn.llmCtx;
  s.q = contextTurn.q;
  s.compactedBefore = contextTurn.compacted;
  return 'next';
}

async function* modelTurnPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, 'next' | 'continue' | 'return'> {
  const {
    turnOpts,
    scopedTrace,
    provider,
    model,
    traceId,
    signal,
    history,
    llmCtx,
    systemPrompt,
    scratchpad,
    hookMeta,
    toolDefs,
    runStats,
    meter,
    progress,
    meterForce,
    emitHook,
    syncHistory,
    sync,
    reportUsageStatus,
    costBudget,
    restoredCost,
    maxTurns,
    compactedBefore,
  } = s;
  const modelTurn = yield* runModelTurn(s.host, {
    opts: turnOpts,
    provider,
    model,
    traceId,
    signal,
    history,
    llmCtx,
    systemPrompt,
    scratchpad,
    hookMeta,
    toolDefs,
    runStats,
    meter,
    progress,
    meterForce,
    trace: scopedTrace,
    emitHook,
    syncHistory,
    sync,
    reportUsageStatus,
    costBudget,
    restoredCost,
    maxTurns,
    turn,
    compactedBefore,
  });
  if (modelTurn.kind === 'terminated') return 'return';
  if (modelTurn.kind === 'continue') return 'continue';
  s.modelTurn = modelTurn;
  return 'next';
}

// biome-ignore lint/correctness/useYield: 阶段内只改写 RunSession 状态并经 yield* 返回收尾信号，不直接产生增量事件
async function* assistantPostPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, 'next'> {
  if (!s.modelTurn) return 'next';
  const { scopedTrace, opts, progress, emitHook, toolDefs, history, traceId, model, systemPrompt, scratchpad } = s;
  let { text, reasoning, collected } = s.modelTurn;
  const { finalTurn, issuedTools, issuedAuthorizedTools } = s.modelTurn;
  if (text) {
    const { clean, extracted } = stripThinking(text, reasoning);
    if (clean !== text || extracted) {
      scopedTrace
        .startStep({ traceId, turn, type: 'system', name: 'thinking-strip', parentId: opts.parentStepId })
        .finish({ outputSummary: `从正文剥离思考内容 ${extracted.length} 字符` });
      text = clean;
      if (!reasoning && extracted) reasoning = extracted;
    }
  }
  if (progress.continuedAnswer && !collected.length && text.trim()) {
    text = progress.continuedAnswer + text;
    progress.continuedAnswer = '';
  }
  await emitHook('agent.after_llm', {
    traceId,
    turn,
    model,
    history,
    systemPrompt,
    tools: toolDefs,
    scratchpad,
    content: text,
    reasoning,
    toolCalls: collected,
  });
  if (finalTurn && collected.length) collected = [];
  history.push({
    role: 'assistant',
    content: text || null,
    tool_calls: collected.length ? collected : undefined,
  });
  s.turnText = text;
  s.turnReasoning = reasoning;
  s.collected = collected;
  s.issuedTools = issuedTools;
  s.finalTurn = finalTurn;
  s.finalTurn = finalTurn;
  s.issuedAuthorizedTools = issuedAuthorizedTools;
  return 'next';
}

async function* noToolPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, 'next' | 'continue' | 'return'> {
  const {
    llmCtx,
    scopedTrace,
    opts,
    traceId,
    maxTurns,
    q,
    history,
    provider,
    model,
    systemPrompt,
    cacheScope,
    finalTurn,
    sandboxRoot,
    deadlineAt,
    meter,
    runStats,
    toolDefs,
    emptyResponses,
    restoredCost,
    emitFinish,
    syncHistory,
  } = s;
  if (!s.collected.length) {
    const outcome = yield* finishWithoutTools({
      kernel: s.host.kernel,
      opts,
      traceId,
      turn,
      maxTurns,
      finalTurn,
      progress: s.progress,
      q,
      text: s.turnText,
      history,
      llmHistory: llmCtx.history,
      provider,
      model,
      systemPrompt,
      cacheScope,
      sandboxRoot,
      deadlineAt,
      meter,
      runStats,
      toolDefs,
      reasoning: s.turnReasoning,
      emptyResponses,
      restoredCost,
      trace: scopedTrace,
      emitFinish,
      syncHistory,
    });
    if (outcome === 'continue') return 'continue';
    return 'return';
  }
  return 'next';
}

function buildToolTurnArgs(s: RunSession, turn: number) {
  return {
    opts: s.opts,
    traceId: s.traceId,
    turn: turn,
    model: s.model,
    providerId: s.provider.id,
    history: s.history,
    systemPrompt: s.systemPrompt,
    toolDefs: s.toolDefs,
    issuedTools: s.issuedTools,
    issuedAuthorizedTools: s.issuedAuthorizedTools,
    scratchpad: s.scratchpad,
    hookMeta: s.hookMeta,
    sandboxRoot: s.sandboxRoot,
    toolTimeout: s.toolTimeout,
    signal: s.signal,
    meter: s.meter,
    runStats: s.runStats,
    restoredCost: s.restoredCost,
    costBudget: s.costBudget,
    trace: s.scopedTrace,
    emitHook: s.emitHook,
    noteToolCall: s.noteToolCall,
    pendingApprovals: s.host.pendingApprovals,
    collected: s.collected,
    q: s.q,
    deadlineExpired: s.deadlineExpired,
    deadlineAt: s.deadlineAt,
    emitFinish: s.emitFinish,
    progress: s.progress,
    toolLoopBreaker: s.toolLoopBreaker,
  };
}

async function* toolExecPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, 'next' | 'return'> {
  const { availableTools, toolDefs } = s;
  s.pendingHandoff = null;
  const toolTurn = yield* runToolTurn(s.host.kernel, buildToolTurnArgs(s, turn));
  if (toolTurn.kind === 'terminated') return 'return';
  if (toolTurn.stored && s.lazyResultTool) {
    // 长结果已被截断并写入 resultRef：下一轮才把 recall 工具挂到模型面。
    availableTools.push(s.lazyResultTool);
    toolDefs.push(annotateToolDef(s.lazyResultTool));
    s.lazyResultTool = undefined;
  }
  s.pendingHandoff = toolTurn.handoff ?? null;
  return 'next';
}

async function* handoffCheckpointPhase(s: RunSession, turn: number): AsyncGenerator<AgentEvent, boolean> {
  const { history, q, meter, syncHistory, emitFinish, opts, runStats, restoredCost, toolDefs } = s;
  if (s.pendingHandoff) {
    history.push({ role: 'system', content: `【角色移交】任务已移交给「${s.pendingHandoff.role}」：${s.pendingHandoff.objective}` });
    s.host.kernel.budget.recordTask({
      type: classifyTask(q),
      turns: turn + 1,
      cost: meter.cost,
      failed: false,
      ts: Date.now(),
    });
    syncHistory();
    emitFinish('handoff', q, '', turn + 1);
    yield { type: 'handoff', role: s.pendingHandoff.role, objective: s.pendingHandoff.objective };
    return true;
  }
  await opts.onCheckpoint?.(
    (opts.turnOffset ?? 0) + turn,
    history,
    {
      toolResults: runStats.toolResults.map((result) => ({ ...result })),
      costUsd: restoredCost + meter.cost,
      enabledTools: enabledToolNames(toolDefs),
      releasedTools: releasedToolNames(toolDefs),
      selectedCapabilities: selectedCapabilityNames(toolDefs),
      capabilityConflicts: capabilityConflicts(toolDefs),
    },
    { phase: 'turn_end' },
  );
  return false;
}

/** 驱动主 turn 循环（每阶段返回控制流标记映射原 continue / return）。 */
export async function* runTurnLoop(s: RunSession): AsyncGenerator<AgentEvent, boolean> {
  for (let turn = 0; turn < s.maxTurns + (s.progress.graceExtraTurns ?? 0); turn++) {
    if ((yield* turnPrepPhase(s, turn)) === 'return') return false;
    const mt = yield* modelTurnPhase(s, turn);
    if (mt === 'return') return false;
    if (mt === 'continue') continue;
    yield* assistantPostPhase(s, turn);
    const nt = yield* noToolPhase(s, turn);
    if (nt === 'return') return false;
    if (nt === 'continue') continue;
    if ((yield* toolExecPhase(s, turn)) === 'return') return false;
    if (yield* handoffCheckpointPhase(s, turn)) return false;
  }
  return true;
}
