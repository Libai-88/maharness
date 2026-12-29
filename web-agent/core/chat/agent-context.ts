/**
 * core/chat/agent-context.ts —— 模型调用前的上下文组装阶段。
 *
 * 只负责 before_llm 钩子、压缩、Context Provider 注入与 L1 缓存命中；
 * 不发起模型调用，也不执行工具。
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentEvent,
  AgentHookCtx,
  KernelLike,
  LLMMessage,
  ProviderDef,
  RunOptions,
  ToolDef,
  TraceLike,
} from '../../kernel/plugin-api';
import {
  ContextCapacityError,
  countMessageTokens,
  DEFAULT_CONTEXT_TOKENS,
  enabledToolNames,
  estimateTokens,
  isUserMessage,
  modelOutputBudget,
} from './agent-runtime';
import type { RunMeter } from './agent-support';
import { answerCacheKey } from './answer-cache';
import { compactRequestFor, ephemeralMessagesFor } from './agent-model-plan';
import { injectToolContext } from './history-edit';
import { resolveHarnessProfile } from './profile';

const CONTEXT_PROVIDER_BUDGET = 1500;

export interface TurnContextInput {
  opts: RunOptions;
  provider: ProviderDef;
  model: string;
  traceId: string;
  signal?: AbortSignal;
  turn: number;
  history: LLMMessage[];
  systemPrompt: string;
  toolDefs: ToolDef[];
  scratchpad: Record<string, unknown>;
  hookMeta: { sandboxRoot: string; runId?: string; sessionId?: string; tenantId?: string };
  meter: RunMeter;
  sync: { count: number };
  trace: TraceLike;
  cacheScope: string;
  emitHook: (event: string, ctx: AgentHookCtx) => Promise<void>;
  syncHistory: () => void;
  emitFinish: (outcome: 'cached', question: string, answer: string, turns: number) => void;
}

export type TurnContextResult = { kind: 'cached' } | { kind: 'ready'; llmCtx: AgentHookCtx; q: string; compacted: boolean };

interface ContextStage extends TurnContextInput {
  llmCtx: AgentHookCtx;
}

/** 压缩失败是否必须中止本轮（取消、容量硬错误、预算不确定或持久化 run）。 */
function isFatalCompactError(error: unknown, signal: AbortSignal | undefined, runId: string | undefined): boolean {
  return (
    signal?.aborted === true ||
    error instanceof ContextCapacityError ||
    (error as { code?: string })?.code === 'MODEL_BUDGET_UNCERTAIN' ||
    runId !== undefined
  );
}

/** 超预算时的可选压缩：就地替换历史并重置同步游标；返回是否真的压缩。 */
async function maybeCompactBeforeLlm(kernel: KernelLike, ctx: ContextStage): Promise<boolean> {
  const { opts, provider, model, toolDefs, meter, sync } = ctx;
  const { llmCtx } = ctx;
  if (!opts.compactFn) return false;
  // freehand 的模型面默认不主动摘要；上下文由模型自己用 history_edit 管理。
  // 真正的 last-resort 在模型调用前（硬窗口）或 provider overflow 时触发。
  if (resolveHarnessProfile(opts.harnessProfile).contextPolicy === 'model') return false;
  const ctxMaxTokens = opts.contextWindow ?? kernel.config.get<number>('context.maxTokens', DEFAULT_CONTEXT_TOKENS);
  const contextBudget = Math.max(0, ctxMaxTokens - modelOutputBudget(provider, model, ctxMaxTokens).limit);
  const ephemeralTokens = estimateTokens(JSON.stringify(ephemeralMessagesFor(opts, ctx.turn, llmCtx.history, enabledToolNames(toolDefs))));
  if (countMessageTokens(llmCtx.history, provider.tokenizer) + ephemeralTokens <= contextBudget) return false;
  try {
    const compacted = await opts.compactFn(
      llmCtx.history,
      ctxMaxTokens,
      ctx.signal,
      (usage) => {
        meter.input += usage.input;
        meter.output += usage.output;
        meter.cost += usage.cost;
        opts.onUsage?.({ input: meter.input, output: meter.output, cost: meter.cost });
      },
      compactRequestFor(opts, ctx.systemPrompt, toolDefs),
    );
    if (compacted && compacted !== llmCtx.history) {
      llmCtx.history.splice(0, llmCtx.history.length, ...compacted);
      sync.count = llmCtx.history.length;
      return true;
    }
  } catch (error) {
    if (isFatalCompactError(error, ctx.signal, opts.runId)) throw error;
  }
  return false;
}

/** before_llm 钩子、必需消息回填、工具上下文、压缩与同步游标重置。 */
async function applyBeforeLlm(kernel: KernelLike, ctx: ContextStage): Promise<boolean> {
  const { opts, toolDefs, emitHook } = ctx;
  const { llmCtx } = ctx;
  const knownMessages = new Set(llmCtx.history);
  const requiredMessages = llmCtx.history
    .filter((message) => message.context?.retention === 'required')
    .map((message) => structuredClone(message));
  await emitHook('agent.before_llm', llmCtx);
  for (let index = 0; index < llmCtx.history.length; index++) {
    const message = llmCtx.history[index];
    if (!knownMessages.has(message))
      llmCtx.history[index] = {
        ...message,
        role: message.role === 'system' ? 'user' : message.role,
        context: {
          id: `observation:${randomUUID()}`,
          source: 'plugin-observation',
          scope: 'run',
          trust: 'untrusted',
          retention: 'summarize',
        },
      };
  }
  for (const required of requiredMessages) {
    const index = llmCtx.history.findIndex((message) => message.context?.id === required.context?.id);
    if (index < 0) llmCtx.history.unshift(required);
    else llmCtx.history[index] = required;
  }
  injectToolContext(llmCtx.history, toolDefs, opts.toolContext);
  opts.historyArchive?.save?.(llmCtx.history);
  return maybeCompactBeforeLlm(kernel, ctx);
}

/** 统一 Context Provider 的两种返回形态。 */
function contributionParts(contribution: string | { content?: string; source?: string }): { content?: string; source?: string } {
  return typeof contribution === 'string' ? { content: contribution } : contribution;
}

function contextSource(id: string, scopedIds: Set<string>, source?: string): string {
  return scopedIds.has(id) ? `task-plugin-context:${source ?? id}` : (source ?? id);
}

function contextRetention(id: string, scopedIds: Set<string>): 'ephemeral' | 'summarize' {
  return scopedIds.has(id) ? 'ephemeral' : 'summarize';
}

interface DesiredContextItem {
  id: string;
  tokens: number;
  summary: string;
  message: LLMMessage;
}

function contextMetaEqual(a: LLMMessage['context'], b: LLMMessage['context']): boolean {
  return a?.id === b?.id && a?.source === b?.source && a?.scope === b?.scope && a?.trust === b?.trust && a?.retention === b?.retention;
}

function buildDesiredContextItems(
  providers: ContextProviderLike[],
  scopedIds: Set<string>,
  input: ContextContentInput,
): DesiredContextItem[] {
  const out: DesiredContextItem[] = [];
  let ctxTokens = 0;
  for (const cp of providers) {
    const item = tryBuildContextItem(cp, scopedIds, input, ctxTokens);
    if (!item) continue;
    ctxTokens += item.tokens;
    out.push(item);
  }
  return out;
}

interface ContextProviderLike {
  id: string;
  description?: string;
  maxTokens?: number;
  contentFn: (input: ContextContentInput) => string | { content?: string; source?: string } | null;
}

interface ContextContentInput {
  history: LLMMessage[];
  systemPrompt: string;
  scratchpad: Record<string, unknown>;
  sessionId?: string;
  tenantId?: string;
  sandboxRoot?: string;
}

function tryBuildContextItem(
  cp: ContextProviderLike,
  scopedIds: Set<string>,
  input: ContextContentInput,
  usedTokens: number,
): DesiredContextItem | null {
  try {
    const contribution = cp.contentFn(input);
    if (!contribution) return null;
    const { content, source } = contributionParts(contribution);
    if (!content) return null;
    const t = estimateTokens(content);
    if (t > Math.min(CONTEXT_PROVIDER_BUDGET - usedTokens, cp.maxTokens ?? Number.POSITIVE_INFINITY)) return null;
    return {
      id: cp.id,
      tokens: t,
      summary: `${cp.id}${source ? `/${source}` : ''} 注入 ${t} tokens${cp.description ? `（${cp.description.slice(0, 40)}）` : ''}`,
      message: {
        role: 'user',
        content,
        context: {
          id: `context:${cp.id}`,
          source: contextSource(cp.id, scopedIds, source),
          scope: 'run',
          trust: 'reference',
          retention: contextRetention(cp.id, scopedIds),
        },
      },
    };
  } catch {
    return null;
  }
}

/** 原位放置 context：未变化的 provider 保留原槽位与原对象引用，保住前缀缓存。 */
function placeContextItems(
  history: LLMMessage[],
  desired: DesiredContextItem[],
): { next: LLMMessage[]; changed: DesiredContextItem[]; touched: boolean } {
  const byId = new Map(desired.map((d) => [d.id, d]));
  const used = new Set<string>();
  const changed: DesiredContextItem[] = [];
  const next: LLMMessage[] = [];
  let touched = false;

  for (const message of history) {
    if (!message.context?.source.startsWith('task-plugin-context:')) {
      next.push(message);
      continue;
    }
    const exact = byId.get(message.context.id.replace(/^context:/, ''));
    const candidate =
      exact && !used.has(exact.id) ? exact : desired.find((d) => !used.has(d.id) && d.message.context?.source === message.context?.source);
    if (!candidate) {
      touched = true; // provider 已移除或本轮超预算，清理旧槽位
      continue;
    }
    used.add(candidate.id);
    if (message.content === candidate.message.content && contextMetaEqual(message.context, candidate.message.context)) {
      next.push(message);
    } else {
      next.push(candidate.message);
      changed.push(candidate);
      touched = true;
    }
  }

  for (const item of desired) {
    if (used.has(item.id)) continue;
    used.add(item.id);
    next.push(item.message);
    changed.push(item);
    touched = true;
  }
  return { next, changed, touched };
}

/** Context Provider 注入：原位稳定锚点 + 内容未变零替换，保住前缀缓存；超预算丢弃低权重。 */
function injectContextProviders(kernel: KernelLike, ctx: ContextStage): void {
  const { opts, traceId, turn, systemPrompt, scratchpad, hookMeta, trace } = ctx;
  const { llmCtx } = ctx;
  const scopedContexts = opts.scopedCapabilities?.('context') ?? [];
  const scopedIds = new Set(scopedContexts.map((cap) => cap.context.id));
  const ctxProviders = [...(turn === 0 ? kernel.plugins.capabilities('context') : []), ...scopedContexts]
    .map((c) => c.context)
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  const desired = buildDesiredContextItems(ctxProviders, scopedIds, {
    history: llmCtx.history,
    systemPrompt,
    scratchpad,
    sessionId: hookMeta.sessionId,
    tenantId: hookMeta.tenantId,
    sandboxRoot: hookMeta.sandboxRoot,
  });
  const placed = placeContextItems(llmCtx.history, desired);
  if (placed.touched) llmCtx.history.splice(0, llmCtx.history.length, ...placed.next);
  for (const item of placed.changed) {
    const cStep = trace.startStep({ traceId, turn, parentId: opts.parentStepId, type: 'system', name: 'context-inject' });
    cStep.finish({ outputSummary: item.summary });
  }
}

/** L1 语义缓存：首轮真实问题且启用缓存时直接返回答案；返回是否命中。 */
async function* answerFromCache(kernel: KernelLike, ctx: ContextStage): AsyncGenerator<AgentEvent, { q: string; hit: boolean }> {
  const { opts, provider, model, traceId, turn, systemPrompt, cacheScope, trace, syncHistory, emitFinish, toolDefs } = ctx;
  const { llmCtx } = ctx;
  const realUsers = llmCtx.history.filter(isUserMessage);
  const q = realUsers[realUsers.length - 1]?.content ?? '';
  syncHistory();
  // 带任务契约的 run 必须经过真实执行与验收；缓存答案没有本次 run 的工具证据。
  if (!kernel.config.get<boolean>('cache.semanticAnswers', false) || turn !== 0 || q.length < 8 || opts.task) return { q, hit: false };
  const { promptKey, scope } = answerCacheKey({
    q,
    provider,
    model,
    systemPrompt,
    opts,
    history: llmCtx.history,
    activeTools: enabledToolNames(toolDefs),
    cacheScope,
  });
  const cached = await kernel.cache.l1Get(q, promptKey, scope, opts.tenantId);
  if (!cached.hit || !cached.answer) return { q, hit: false };
  // 命中学习：把当前措辞也回填（沿用来源条目的作用域，同义改写可连续命中）。
  void kernel.cache.l1Set(q, cached.answer, promptKey, cached.hitScope, opts.tenantId);
  const tIn = llmCtx.history.reduce((total, m) => total + estimateTokens(m.content ?? ''), 0);
  const tOut = estimateTokens(cached.answer);
  const saved = (tIn / 1_000_000) * (provider.prices?.in ?? 0) + (tOut / 1_000_000) * (provider.prices?.out ?? 0);
  kernel.cache.recordSavedCost(saved);
  const step = trace.startStep({
    traceId,
    turn,
    parentId: opts.parentStepId,
    type: 'cache_hit',
    name: 'L1',
    cacheLayer: 'L1',
    cacheKey: cached.key ?? '',
  });
  const cacheMeta = cached.meta;
  const provenance = cacheMeta
    ? `来源=${cacheMeta.match}，作用域=${cacheMeta.scope ?? 'global'}，剩余 ${Math.ceil(cacheMeta.ttlRemainingMs / 60_000)} 分钟，第 ${cacheMeta.hits} 次`
    : '来源=unknown';
  step.finish({
    outputSummary: `L1 语义缓存命中（${provenance}）：${cached.answer.slice(0, 60)}…`,
    tokensIn: tIn,
    tokensOut: tOut,
  });
  yield { type: 'delta', text: cached.answer };
  yield {
    type: 'assistant_done',
    content: cached.answer,
    reasoning: '',
    usage: { input: tIn, output: tOut },
    cost: 0,
    cached: true,
  };
  emitFinish('cached', q, cached.answer, turn);
  return { q, hit: true };
}

export async function* prepareTurnContext(kernel: KernelLike, input: TurnContextInput): AsyncGenerator<AgentEvent, TurnContextResult> {
  const llmCtx: AgentHookCtx = {
    traceId: input.traceId,
    turn: input.turn,
    model: input.model,
    history: input.history,
    systemPrompt: input.systemPrompt,
    tools: input.toolDefs,
    scratchpad: input.scratchpad,
    ...input.hookMeta,
  };
  const ctx: ContextStage = { ...input, llmCtx };
  const compacted = await applyBeforeLlm(kernel, ctx);
  injectContextProviders(kernel, ctx);
  const cache = yield* answerFromCache(kernel, ctx);
  return cache.hit ? { kind: 'cached' } : { kind: 'ready', llmCtx, q: cache.q, compacted };
}
