import { randomUUID } from 'node:crypto';
import { makeRunner } from '../../kernel/core-sdk/runtime';
import { READ_ONLY_TOOL_NAMES } from '../../kernel/core-sdk/tools';
import type { PluginContext, ProviderDef, ToolContext, ToolDef } from '../../kernel/plugin-api';
import { REVIEWER_SYSTEM_PROMPT } from './prompts';
import { parseReview } from './review-parse';
import type { SubagentRuntime } from './runtime';

interface ReviewPlan {
  provider: ProviderDef;
  model: string;
  tools: ToolDef[];
  runner: NonNullable<ReturnType<typeof makeRunner>>;
}

interface ReviewRun {
  answer: string;
  toolCalls: number;
  usage: { input: number; output: number };
  cost: number;
  error?: string;
}

export function registerReviewTool(ctx: PluginContext, runtime: SubagentRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network', 'delegate'],
      name: 'run_review',
      delegates: true,
      risk: 'low',
      costHint: 'medium',
      sideEffect: 'external',
      limits: '审查子代理最多 8 轮；成本 ≈ 多次 LLM 调用',
      output: '{verdict, summary, issues: [{severity, point, evidence}], confidence, traceId}',
      outputSchema: {
        type: 'object',
        required: ['verdict', 'summary', 'issues', 'confidence'],
        properties: {
          verdict: { type: 'string', enum: ['pass', 'concern', 'fail'] },
          summary: { type: 'string' },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              required: ['severity', 'point'],
              properties: {
                severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
                point: { type: 'string' },
                evidence: { type: 'string' },
              },
            },
          },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
      timeoutMs: 240_000,
      description:
        '用全新上下文的独立审查者审查产出（生成/评估分离，对抗偏见）：' +
        '审查者只标记正确性与需求符合度缺陷（不追逐风格），结论以只读取证为准，输出 {verdict, issues, confidence}。' +
        '用于：重要交付物在提交/告知用户前自查；对关键结论做独立复核；发现矛盾时裁决。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '要审查的产出内容或说明（≤2000 字符；涉及文件时给出路径，审查者会自己读取核验）' },
          criteria: { type: 'string', description: '可选：审查标准（默认：正确性与需求符合度）' },
        },
        required: ['target'],
      },
      handler: reviewHandler(ctx, runtime),
    },
  });
}

function reviewHandler(ctx: PluginContext, runtime: SubagentRuntime) {
  return async (args: { target?: string; criteria?: string }, tctx: ToolContext) => {
    const target = String(args.target ?? '').trim();
    if (!target) return { ok: false, error: '缺少 target' };
    if (target.length > 2000) return { ok: false, error: 'target 过长（≤2000 字符）；文件内容请用路径引用，审查者会自己读取' };
    if (tctx.delegate) return await delegateReview(tctx, target, args.criteria);
    const plan = resolveReviewPlan(ctx, runtime, target, args.criteria);
    if ('error' in plan) return { ok: false, error: plan.error };
    const quota = ctx.kernel.budget.consumeSubagentQuota(tctx.sessionId ?? '');
    if (!quota.allowed) return { ok: false, error: `审查配额已用尽（10 分钟窗口内限额，剩余 ${quota.remaining}）。请稍后再试。` };
    const releaseSlot = ctx.kernel.budget.reserveSubagentSlots(1);
    if (!releaseSlot) {
      quota.refund?.();
      return { ok: false, error: '审查资源繁忙（进程活动子任务上限已满），本次未启动且配额已退还。' };
    }
    try {
      const traceId = `rev-${randomUUID().slice(0, 8)}`;
      const outcome = await executeReview(plan, plan.objective, tctx, traceId, runtime);
      if (outcome.error) return { ok: false, error: `审查失败: ${outcome.error}` };
      let review = parseReview(outcome.answer);
      if (!review.parsed) {
        const repair = await repairReview(plan, outcome, tctx, traceId);
        outcome.usage = { input: outcome.usage.input + repair.usage.input, output: outcome.usage.output + repair.usage.output };
        outcome.cost += repair.cost;
        const repaired = parseReview(repair.text);
        if (repaired.parsed) review = repaired;
      }
      return formatReview(review, outcome, traceId);
    } finally {
      releaseSlot();
    }
  };
}

async function delegateReview(tctx: ToolContext, target: string, criteria?: string) {
  const result = await tctx.delegate?.(
    {
      objective: `审查标准：${criteria || '正确性与需求符合度'}。待审查产出：${target}`,
      tools: 'read',
      maxTurns: 8,
      instructions: REVIEWER_SYSTEM_PROMPT,
    },
    tctx.signal,
  );
  if (!result) return { ok: false, error: '委派服务不可用' };
  const { parsed, ...review } = parseReview(result.answer);
  return {
    ok: !result.error && parsed,
    error: result.error ?? (parsed ? undefined : '审查输出不符合 JSON 契约'),
    data: { ...review, ...result, subagentCost: { cost: result.cost, tokensIn: result.tokensIn, tokensOut: result.tokensOut } },
  };
}

function resolveReviewPlan(
  ctx: PluginContext,
  runtime: SubagentRuntime,
  target: string,
  criteria?: string,
): (ReviewPlan & { objective: string }) | { error: string } {
  const chatSvc = runtime.chat();
  if (!chatSvc?.providers?.[0]) return { error: 'chat 服务不可用（未配置 LLM Provider 或对话引擎未加载），无法委派审查' };
  const objective = `审查以下产出。审查标准：${criteria ? String(criteria).trim() : '正确性与需求符合度'}。\n\n【待审查产出/说明】\n${target}`;
  const route = chatSvc.routeForTask?.(objective, ctx.config.get<Record<string, string>>('agent.modelRouting', {}), chatSvc.providers);
  const provider = route?.provider ?? chatSvc.providers[0];
  if (!provider) return { error: 'chat 服务不可用（未配置 LLM Provider 或对话引擎未加载），无法委派审查' };
  const runner = makeRunner(ctx.kernel, ctx.bus);
  if (!runner) return { error: '执行循环服务（service:runner）不可用——对话引擎插件未加载，无法委派审查' };
  return {
    provider,
    model: route?.model ?? provider.defaultModel,
    tools: ctx.kernel.plugins
      .capabilities('tool')
      .map((c) => c.tool)
      .filter((t) => READ_ONLY_TOOL_NAMES.has(t.name)),
    runner,
    objective,
  };
}

async function executeReview(
  plan: ReviewPlan,
  objective: string,
  tctx: ToolContext,
  traceId: string,
  runtime: SubagentRuntime,
): Promise<ReviewRun> {
  const run: ReviewRun = { answer: '', toolCalls: 0, usage: { input: 0, output: 0 }, cost: 0 };
  try {
    for await (const ev of plan.runner.run({
      provider: plan.provider,
      model: plan.model,
      messages: [{ role: 'user', content: objective }],
      systemPrompt: runtime.withUserRules(REVIEWER_SYSTEM_PROMPT),
      tools: plan.tools,
      traceId,
      maxTurns: 8,
      parentStepId: tctx.stepId,
      signal: tctx.signal,
      sessionId: tctx.sessionId,
      tenantId: tctx.tenantId,
      principalRole: tctx.principal?.role,
      sandboxRoot: tctx.sandboxRoot,
      costBudget: (tctx as ToolContext & { remainingBudget?: number }).remainingBudget,
      ...(plan.provider.capabilities?.structuredOutput ? { responseFormat: { type: 'json_object' as const } } : {}),
    })) {
      if (ev.type === 'delta') run.answer += ev.text;
      else if (ev.type === 'tool_result') run.toolCalls++;
      else if (ev.type === 'assistant_done') {
        run.usage = ev.usage;
        run.cost = ev.cost;
      } else if (ev.type === 'error') run.error = ev.error;
    }
  } catch (err) {
    run.error = err instanceof Error ? err.message : String(err);
  }
  return run;
}

function repairPrompt(answer: string): string {
  return [
    '把下面这段审查输出重写为严格 JSON，只输出 JSON，不要解释或代码围栏。',
    'schema: {"verdict":"pass|concern|fail","summary":"一句话","issues":[{"severity":"critical|major|minor","point":"问题","evidence":"证据"}],"confidence":0-1}',
    `原文：\n${answer.slice(0, 4000)}`,
  ].join('\n');
}

async function repairReview(
  plan: ReviewPlan,
  outcome: ReviewRun,
  tctx: ToolContext,
  traceId: string,
): Promise<{ text: string; usage: { input: number; output: number }; cost: number }> {
  const repaired = { text: '', usage: { input: 0, output: 0 }, cost: 0 };
  try {
    for await (const ev of plan.runner.run({
      provider: plan.provider,
      model: plan.model,
      messages: [{ role: 'user', content: repairPrompt(outcome.answer) }],
      systemPrompt: '你是 JSON 修复器。只输出符合 schema 的 JSON，不要输出其他内容。',
      tools: [],
      traceId,
      maxTurns: 1,
      parentStepId: tctx.stepId,
      signal: tctx.signal,
      sessionId: tctx.sessionId,
      tenantId: tctx.tenantId,
      principalRole: tctx.principal?.role,
      sandboxRoot: tctx.sandboxRoot,
      costBudget:
        (tctx as ToolContext & { remainingBudget?: number }).remainingBudget === undefined
          ? undefined
          : Math.max((tctx as ToolContext & { remainingBudget: number }).remainingBudget - outcome.cost, 0),
      ...(plan.provider.capabilities?.structuredOutput ? { responseFormat: { type: 'json_object' as const } } : {}),
    })) {
      if (ev.type === 'delta') repaired.text += ev.text;
      else if (ev.type === 'assistant_done') {
        repaired.usage = ev.usage;
        repaired.cost = ev.cost;
      }
    }
  } catch {
    /* 修复失败保留原降级结果 */
  }
  return repaired;
}

function formatReview(review: ReturnType<typeof parseReview>, outcome: ReviewRun, traceId: string) {
  const { parsed: _parsed, ...reviewData } = review;
  return {
    ok: true,
    data: {
      ...reviewData,
      toolCalls: outcome.toolCalls,
      tokensIn: outcome.usage.input,
      tokensOut: outcome.usage.output,
      cost: outcome.cost,
      traceId,
      subagentCost: { cost: outcome.cost, tokensIn: outcome.usage.input, tokensOut: outcome.usage.output },
    },
  };
}
