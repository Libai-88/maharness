/**
 * core/chat/agent-finish.ts —— 一次 run 的收尾阶段。
 *
 * 只负责最终答复入库、任务验收、答案缓存与完成事件；不参与模型调用与工具执行。
 */
import type { AgentEvent, KernelLike } from '../../kernel/plugin-api';
import type { AnswerFinishInput } from './agent-support';
import { answerCacheKey } from './answer-cache';
import { classifyTask, verifyTaskContract } from './agent-runtime';

/** 任务验收：有任务契约才执行，验收事件先于最终答复。 */
async function* verifyAnswer(input: AnswerFinishInput): AsyncGenerator<AgentEvent> {
  input.syncHistory();
  const { opts, traceId, text, turn, sandboxRoot, runStats, trace } = input;
  const task = opts.task;
  const verification = task?.acceptance.length
    ? verifyTaskContract(task, { answer: text, toolResults: runStats.toolResults, sandboxRoot })
    : undefined;
  if (!verification || !task) return;
  const step = trace.startStep({
    traceId,
    turn,
    type: 'system',
    name: 'task-verification',
    inputSummary: task.objective,
    parentId: opts.parentStepId,
  });
  step[verification.verified ? 'finish' : 'fail'](verification.verified ? '任务验收完成' : '任务验收未完成', {
    outputSummary: JSON.stringify(verification.checks.map((check) => ({ ok: check.ok, reason: check.reason }))),
  });
  const checks =
    verification.checks.length > 0
      ? verification.checks.map((c) => ({ ok: c.ok, reason: c.reason }))
      : [{ ok: false, reason: '任务缺少可检查的验收条件，无法验证完成' }];
  const evidence = verification.evidence.map((e) => ({ source: e.source, detail: e.detail, traceStepId: step.id }));
  yield verification.status === 'verified'
    ? { type: 'task_verified', objective: task.objective, checks, evidence }
    : verification.status === 'partial'
      ? { type: 'task_partial', objective: task.objective, checks, evidence }
      : { type: 'task_failed', objective: task.objective, checks, evidence };
}

/** 完成事件与答案缓存：只在用户显式启用缓存时写入。 */
async function* emitAnswer(kernel: KernelLike, input: AnswerFinishInput): AsyncGenerator<AgentEvent> {
  const { opts, q, text, turn, finalTurn, runReasoning, llmHistory, provider, model, systemPrompt, cacheScope, meter, emitFinish } = input;
  if (kernel.config.get<boolean>('cache.semanticAnswers', false) && q.length >= 8 && text.trim() && !opts.task) {
    const { promptKey, scope } = answerCacheKey({
      q,
      provider,
      model,
      systemPrompt,
      opts,
      history: llmHistory,
      cacheScope,
    });
    void kernel.cache.l1Set(q, text, promptKey, scope, opts.tenantId);
  }
  kernel.budget.recordTask({ type: classifyTask(q), turns: turn + 1, cost: meter.cost, failed: false, ts: Date.now() });
  yield {
    type: 'assistant_done',
    content: text,
    reasoning: runReasoning,
    usage: { input: meter.input, output: meter.output },
    cost: meter.cost,
    forcedFinal: finalTurn,
  };
  emitFinish('answered', q, text, turn + 1);
}

export async function* finishAnswer(kernel: KernelLike, input: AnswerFinishInput): AsyncGenerator<AgentEvent> {
  yield* verifyAnswer(input);
  yield* emitAnswer(kernel, input);
}
