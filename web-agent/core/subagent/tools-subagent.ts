import { randomUUID } from 'node:crypto';
import { DELEGATION_TOOL_NAMES, makeRunner, READ_ONLY_TOOL_NAMES } from './sdk';
import type { PluginContext, ProviderDef, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { SUB_SYSTEM_PROMPT } from './prompts';
import { settleSubagentRun } from './cost-ledger';
import type { SubagentRuntime } from './runtime';

interface RunPlan {
  provider: ProviderDef;
  model: string;
  tools: ToolDef[];
  runner: NonNullable<ReturnType<typeof makeRunner>>;
}

interface RunOutcome {
  answer: string;
  toolCalls: number;
  usage: { input: number; output: number };
  cost: number;
  error?: string;
  cancelled: boolean;
  traceId: string;
}

export function registerSubagentTool(ctx: PluginContext, runtime: SubagentRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network', 'delegate'],
      name: 'run_subagent',
      usage: 'run_subagent {"objective":"一句话目标","tools":"read"}',
      delegates: true,
      risk: 'low',
      costHint: 'high',
      sideEffect: 'external',
      limits: '子代理默认 12 轮（maxTurns 可放宽至 24）；成本 ≈ 多次 LLM 调用',
      output: '{answer, toolCalls, tokensIn, tokensOut, cost, traceId, artifacts?}',
      outputSchema: {
        type: 'object',
        required: ['answer', 'toolCalls', 'tokensIn', 'tokensOut', 'cost', 'traceId'],
        properties: {
          answer: { type: 'string' },
          toolCalls: { type: 'integer', minimum: 0 },
          tokensIn: { type: 'integer', minimum: 0 },
          tokensOut: { type: 'integer', minimum: 0 },
          cost: { type: 'number', minimum: 0 },
          traceId: { type: 'string' },
          artifacts: { type: 'array' },
        },
      },
      timeoutMs: 240_000,
      description:
        '委派一个子代理独立完成目标（复用完整 Agent 循环，独立上下文）。' +
        '用于：任务可拆分为多个独立部分时并行分工；或需要独立视角交叉审查自己的产出。' +
        '默认只读工具（侦查/搜索/记忆）；tools="all" 可放开全部工具（含写操作，慎用）。',
      parameters: {
        type: 'object',
        properties: {
          objective: { type: 'string', description: '子代理目标（一句话，明确可交付）' },
          tools: { type: 'string', enum: ['read', 'all'], description: '工具白名单：read=只读（默认），all=全部工具' },
          maxTurns: { type: 'integer', minimum: 1, maximum: 24, description: '最大轮数（默认 12）' },
          plugins: { type: 'array', items: { type: 'string' }, description: '显式继承的父任务活动插件 ID；需要 tools=all 和写入授权' },
        },
        required: ['objective'],
      },
      handler: runSubagentHandler(ctx, runtime),
    },
  });
}

function runSubagentHandler(ctx: PluginContext, runtime: SubagentRuntime) {
  return async (args: { objective?: string; tools?: string; maxTurns?: number; plugins?: string[] }, tctx: ToolContext) => {
    const objective = String(args.objective ?? '').trim();
    if (!objective) return { ok: false, error: '缺少 objective' };
    if (objective.length > 800) return { ok: false, error: 'objective 过长（≤800 字符）' };
    const maxTurns = Math.max(1, Math.min(24, Math.floor(Number(args.maxTurns) || 12)));
    if (tctx.delegate) return await delegateSubagent(tctx, objective, args, maxTurns);
    const plan = resolveRunPlan(ctx, runtime, objective, args.tools === 'all' ? 'all' : 'read');
    if ('error' in plan) return { ok: false, error: plan.error };
    const quota = ctx.kernel.budget.consumeSubagentQuota(tctx.sessionId ?? '');
    if (!quota.allowed) {
      return { ok: false, error: `子代理配额已用尽（10 分钟窗口内限额，剩余 ${quota.remaining}）。确需委派请稍后再试。` };
    }
    const releaseSlot = ctx.kernel.budget.reserveSubagentSlots(1);
    if (!releaseSlot) {
      quota.refund?.();
      return { ok: false, error: '子代理资源繁忙（进程活动子任务上限已满），本次未启动且配额已退还。' };
    }
    try {
      const outcome = await executeSubagent(ctx, runtime, plan, objective, tctx, maxTurns);
      return formatOutcome(outcome);
    } finally {
      releaseSlot();
    }
  };
}

async function delegateSubagent(tctx: ToolContext, objective: string, args: { tools?: string; plugins?: string[] }, maxTurns: number) {
  const result = await tctx.delegate?.(
    {
      objective,
      tools: args.tools === 'all' ? 'all' : 'read',
      maxTurns,
      instructions: SUB_SYSTEM_PROMPT,
      plugins: args.plugins,
    },
    tctx.signal,
  );
  if (!result) return { ok: false, error: '委派服务不可用' };
  return {
    ok: !result.error,
    ...(result.error
      ? { error: result.error, failure: { code: 'DELEGATION_INCOMPLETE', retryable: false, outcome: 'applied' as const } }
      : {}),
    data: { ...result, subagentCost: { cost: result.cost, tokensIn: result.tokensIn, tokensOut: result.tokensOut } },
  };
}

function resolveRunPlan(
  ctx: PluginContext,
  runtime: SubagentRuntime,
  objective: string,
  mode: 'read' | 'all',
): RunPlan | { error: string } {
  const chatSvc = runtime.chat();
  const route = chatSvc?.routeForTask?.(objective, ctx.config.get<Record<string, string>>('agent.modelRouting', {}), chatSvc.providers);
  const provider = route?.provider ?? chatSvc?.providers?.[0];
  if (!provider) return { error: 'chat 服务不可用（未配置 LLM Provider 或对话引擎未加载），无法委派子代理' };
  const allTools = ctx.kernel.plugins
    .capabilities('tool')
    .map((c) => c.tool)
    .filter((tool) => !DELEGATION_TOOL_NAMES.has(tool.name));
  const runner = makeRunner(ctx.kernel, ctx.bus);
  if (!runner) return { error: '执行循环服务（service:runner）不可用——对话引擎插件未加载，无法委派子代理' };
  return {
    provider,
    model: route?.model ?? provider.defaultModel,
    tools: mode === 'all' ? allTools : allTools.filter((t) => READ_ONLY_TOOL_NAMES.has(t.name)),
    runner,
  };
}

async function executeSubagent(
  ctx: PluginContext,
  runtime: SubagentRuntime,
  plan: RunPlan,
  objective: string,
  tctx: ToolContext,
  maxTurns: number,
): Promise<RunOutcome> {
  const traceId = `sub-${randomUUID().slice(0, 8)}`;
  const startedAt = Date.now();
  const state = {
    answer: '',
    usage: { input: 0, output: 0 },
    cost: 0,
    toolCalls: 0,
    error: undefined as string | undefined,
    cancelled: false,
  };
  const remainingBudget = (tctx as ToolContext & { remainingBudget?: number }).remainingBudget;
  try {
    for await (const ev of plan.runner.run({
      provider: plan.provider,
      model: plan.model,
      messages: [{ role: 'user', content: objective }],
      systemPrompt: runtime.withUserRules(SUB_SYSTEM_PROMPT),
      tools: plan.tools,
      traceId,
      runId: tctx.runId,
      approvalSource: 'subagent',
      maxTurns,
      parentStepId: tctx.stepId,
      signal: tctx.signal,
      sessionId: tctx.sessionId,
      tenantId: tctx.tenantId,
      principalRole: tctx.principal?.role,
      sandboxRoot: tctx.sandboxRoot,
      costBudget: remainingBudget,
    })) {
      applySubagentEvent(ctx, ev, state, traceId, tctx.sessionId);
    }
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    state.cancelled = tctx.signal?.aborted === true;
  }
  settleSubagentRun({
    traceId,
    runId: tctx.runId,
    sessionId: tctx.sessionId,
    objective,
    model: plan.model,
    providerId: plan.provider.id,
    startedAt,
    usage: state.usage,
    cost: state.cost,
    error: state.error,
    cancelled: state.cancelled,
  });
  return { ...state, traceId };
}

function applySubagentEvent(
  ctx: PluginContext,
  ev: { type: string; [key: string]: unknown },
  state: { answer: string; usage: { input: number; output: number }; cost: number; toolCalls: number; error?: string; cancelled: boolean },
  traceId: string,
  sessionId?: string,
): void {
  if (ev.type === 'delta') state.answer += String(ev.text ?? '');
  else if (ev.type === 'tool_result') state.toolCalls++;
  else if (ev.type === 'assistant_done') {
    state.usage = ev.usage as { input: number; output: number };
    state.cost = Number(ev.cost ?? 0);
  } else if (ev.type === 'approval_required') {
    ctx.bus.emit({
      type: 'approval.requested',
      traceId,
      ts: Date.now(),
      data: { approvalId: ev.approvalId, name: ev.name, summary: ev.summary, sessionId },
    });
  } else if (ev.type === 'error') {
    state.error = String(ev.error ?? '');
    state.cancelled = ev.kind === 'aborted';
  }
}

function formatOutcome(outcome: RunOutcome) {
  if (outcome.error) {
    return {
      ok: false,
      error: `子代理失败: ${outcome.error}`,
      cancelled: outcome.cancelled,
      toolCalls: outcome.toolCalls,
      tokensIn: outcome.usage.input,
      tokensOut: outcome.usage.output,
      cost: outcome.cost,
      traceId: outcome.traceId,
      subagentCost: { cost: outcome.cost, tokensIn: outcome.usage.input, tokensOut: outcome.usage.output },
    };
  }
  return {
    ok: true,
    data: {
      answer: outcome.answer.trim(),
      toolCalls: outcome.toolCalls,
      tokensIn: outcome.usage.input,
      tokensOut: outcome.usage.output,
      cost: outcome.cost,
      traceId: outcome.traceId,
      subagentCost: { cost: outcome.cost, tokensIn: outcome.usage.input, tokensOut: outcome.usage.output },
    },
  };
}
