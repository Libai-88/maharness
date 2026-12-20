/**
 * compact-summary.ts —— 压缩摘要的模型调用（detached 摘要与前缀复用摘要）。
 * 与 compactHistory 的切分/替换逻辑分离，保证单个函数与文件规模可控。
 */
import { callModel, countMessageTokens } from './agent-runtime';
import type { ChatOptions, LLMMessage, ProviderDef } from '../../kernel/plugin-api';
import { estimateCost } from './provider';
import { buildAttemptCachePlan, usageSettlerFor } from './cache/attempt-plan';
import type { CompactOptions } from './compact';

/** 压缩摘要的前缀标记：检测到它即认为历史已压缩（跳过，不重复总结） */
export const SUMMARY_MARK = '【历史摘要】';
/** 压缩 LLM 调用的超时（毫秒）：压缩是降级路径，不能阻塞主流程过久 */
const COMPACT_TIMEOUT_MS = 30_000;

/** 摘要提示词：只保留任务相关事实，丢弃寒暄与过程（输出必须以标记开头，否则视为失败降级） */
const SUMMARIZE_PROMPT = [
  `你是会话历史摘要器。把以下早期对话压缩为一段「${SUMMARY_MARK}」：`,
  '- 保留：用户的需求与目标、已确定的结论与决策、关键约束（路径/名称/偏好）、任务上下文；',
  '- 丢弃：寒暄、过程性细节、工具输出复述、与任务无关的内容；',
  '- 输出：以「【历史摘要】」开头，保留引用和来源；语言跟随用户。摘要允许丢失细节，不得声称无损。',
].join('\n');

function summaryMaxTokens(segment: LLMMessage[], provider: ProviderDef): number {
  return Math.min(4096, Math.max(256, Math.floor(countMessageTokens(segment, provider.tokenizer) / 4)));
}

function summarizeInstruction(hasOldSummary: boolean): LLMMessage {
  const lines = [SUMMARIZE_PROMPT, '- 只输出摘要正文，不要调用工具，不要复述指令。'];
  if (hasOldSummary) lines.push('- 对话中已有【历史摘要】：将它与后续新增内容合并为一条新的摘要，保留旧摘要中的事实。');
  return {
    role: 'user',
    content: lines.join('\n'),
    context: { id: 'compaction-instruction', source: 'compaction-instruction', scope: 'run', trust: 'core', retention: 'ephemeral' },
  };
}

/** 前缀复用摘要：messages 前段与主请求逐字节一致，只在尾部追加压缩指令。 */
async function summarizeWithPrefix(
  history: LLMMessage[],
  cut: number,
  compressible: LLMMessage[],
  hasOldSummary: boolean,
  opts: CompactOptions,
): Promise<string | null> {
  const { provider, model, reusePrefix } = opts;
  if (!provider || !model || !reusePrefix) return null;
  const messages = [...history.slice(0, cut), summarizeInstruction(hasOldSummary)];
  const sessionKey = reusePrefix.sessionId ?? opts.traceId ?? 'compaction';
  const lineage = reusePrefix.promptCacheLineage ?? sessionKey;
  const cachePlan = buildAttemptCachePlan({
    kernel: opts.kernel,
    provider,
    model,
    lineage,
    sessionKey,
    messages,
    tools: reusePrefix.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
    observe: false,
  });
  return callSummaryModel(
    messages,
    provider,
    model,
    {
      tools: reusePrefix.tools,
      toolChoice: 'none',
      ...(reusePrefix.reasoningEffort ? { reasoningEffort: reusePrefix.reasoningEffort } : {}),
      maxTokens: summaryMaxTokens(compressible, provider),
      cachePlan,
      settleUsage: usageSettlerFor(provider, model, cachePlan),
    },
    opts,
  );
}

/** 调 LLM 压缩一段历史为摘要；失败或输出不符标记时返回 null（调用方降级） */
async function summarizeSegment(segment: LLMMessage[], opts: CompactOptions): Promise<string | null> {
  const { provider, model } = opts;
  if (!provider || !model) return null;
  return callSummaryModel(
    [
      { role: 'system', content: SUMMARIZE_PROMPT },
      {
        role: 'user',
        content: segment
          .map((m) => `${m.role === 'user' ? '用户' : m.role === 'system' ? '既有摘要' : '助手'}: ${m.content ?? ''}`)
          .join('\n---\n'),
      },
    ],
    provider,
    model,
    { maxTokens: summaryMaxTokens(segment, provider) },
    opts,
  );
}

/** 优先复用主请求前缀；前缀路径失败或模型不配合时回退 detached 摘要。 */
export async function summarizeForCompaction(
  history: LLMMessage[],
  cut: number,
  compressible: LLMMessage[],
  summaryInput: LLMMessage[],
  hasOldSummary: boolean,
  opts: CompactOptions,
): Promise<string | null> {
  if (opts.reusePrefix) {
    const prefixed = await summarizeWithPrefix(history, cut, compressible, hasOldSummary, opts);
    if (prefixed) return prefixed;
  }
  return summarizeSegment(summaryInput, opts);
}

interface SummaryAbort {
  signal: AbortSignal;
  stopped: Promise<never>;
  cleanup: () => void;
  aborted: () => boolean;
}

function startSummaryAbort(parent?: AbortSignal): SummaryAbort {
  const abort = new AbortController();
  let rejectStopped!: (error: Error) => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject;
  });
  const cancel = () => {
    abort.abort(parent?.reason);
    rejectStopped(new Error('Context compaction cancelled'));
  };
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => {
    abort.abort('context_timeout');
    rejectStopped(new Error('Context compaction timed out'));
  }, COMPACT_TIMEOUT_MS);
  timeout.unref?.();
  return {
    signal: abort.signal,
    stopped,
    aborted: () => Boolean(parent?.aborted),
    cleanup: () => {
      clearTimeout(timeout);
      parent?.removeEventListener('abort', cancel);
    },
  };
}

interface SummaryUsage {
  usage?: { input: number; output: number };
  settledCost?: number;
  settled: boolean;
}

async function collectSummary(
  provider: ProviderDef,
  messages: LLMMessage[],
  chatOptions: ChatOptions,
  state: SummaryUsage,
): Promise<string> {
  let text = '';
  for await (const chunk of callModel(provider, messages, chatOptions, 'compaction')) {
    if (state.settled) break;
    if (chunk.type === 'delta') text += chunk.text;
    if (chunk.type === 'usage') state.usage = { input: chunk.input, output: chunk.output };
  }
  return text.trim();
}

/** 统一摘要调用的超时/中止/usage 记账；非取消类错误返回 null 交由调用方降级。 */
async function callSummaryModel(
  messages: LLMMessage[],
  provider: ProviderDef,
  model: string,
  options: Omit<ChatOptions, 'model' | 'signal'>,
  opts: CompactOptions,
): Promise<string | null> {
  const guard = startSummaryAbort(opts.signal);
  const state: SummaryUsage = { settled: false };
  const baseSettle = options.settleUsage;
  const chatOptions: ChatOptions = {
    ...options,
    model,
    signal: guard.signal,
    ...(baseSettle
      ? {
          settleUsage: (billed) => {
            const settlement = baseSettle(billed);
            if (settlement) state.settledCost = settlement.cost;
            return settlement;
          },
        }
      : {}),
  };
  try {
    const text = await Promise.race([collectSummary(provider, messages, chatOptions, state), guard.stopped]);
    return text.startsWith(SUMMARY_MARK) ? text : null; // 模型不配合：降级
  } catch (error) {
    if (guard.aborted() || (error as { code?: string })?.code === 'MODEL_BUDGET_UNCERTAIN') throw error;
    return null;
  } finally {
    state.settled = true;
    if (state.usage) {
      const cost = state.settledCost ?? estimateCost(provider, state.usage.input, state.usage.output, model);
      opts.onUsage?.({ ...state.usage, cost });
    }
    guard.cleanup();
  }
}
