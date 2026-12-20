import { callEmbedding, estimateTokens, inferCapabilities, ModelResponseError, normalizeFinishReason } from '../../kernel/core-sdk/model';
/**
 * core/chat/provider.ts —— 多 Provider LLM 客户端（全部自研）
 * 统一走 OpenAI 兼容接口（/chat/completions），原生 fetch + SSE 流式解析，零 SDK 依赖。
 * 环境变量约定：<NAME>_BASE_URL + <NAME>_API_KEY + <NAME>_MODEL（NAME 大写），自动发现。
 * 价格：内置常见模型价格表（每百万 token USD），可用 <NAME>_PRICE_IN/OUT 覆盖。
 *
 * 缓存真实命中：各厂商在 usage 中以不同字段报告前缀缓存命中 token（DeepSeek
 * prompt_cache_hit_tokens / OpenAI·智谱 prompt_tokens_details.cached_tokens /
 * Anthropic cache_read_input_tokens），此处统一归一化为 cachedInput/missInput——
 * 真实命中率只能由 provider 说了算，本地估算不可替代。
 */
import { openAIRequestBody } from './openai-body';
export { openAIResponseFormat, serializeMessages } from './openai-body';
import {
  buildBody as buildAnthropicBody,
  createStreamState as createAnthropicState,
  reduceEvent as reduceAnthropicEvent,
  usageChunks,
} from './anthropic';
import { geminiStream } from './gemini-stream';
import { ExplicitCacheRuntime, applyExplicitAnthropicBody, applyExplicitOpenAIBody } from './cache/explicit-runtime';
import { normalizeLegacyUsage, normalizeUsageDetailed, usageChunkFields } from './cache/usage';
import { degradeAnthropicHints, degradeOpenAIHints } from './cache/request-hints';
import { postWithCacheRetry } from './cache/provider-request';
import { providerRequestSignal } from './request-signal';
import type {
  ChatCachePlan,
  ChatOptions,
  LLMChunk,
  LLMMessage,
  ModelCapability,
  PluginContext,
  ProviderDef,
  ProviderCapabilities,
} from '../../kernel/plugin-api';

/** 各厂商 usage 缓存字段归一化（OpenAI 兼容 + Anthropic 兼容双路）：
 *  - DeepSeek：prompt_cache_hit_tokens + prompt_cache_miss_tokens（和 = prompt_tokens）
 *  - OpenAI / 智谱：prompt_tokens_details.cached_tokens（命中）；miss = prompt - cached
 *  - Anthropic：input_tokens 不含缓存读写；cache_read + cache_creation 分别映射为命中与写入
 *  不识别任何字段（provider 不支持缓存）时返回 undefined，调用方按「无反馈」处理。 */
export function normalizeUsage(raw: Record<string, unknown>): {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  incomplete?: boolean;
} {
  return normalizeLegacyUsage(raw);
}

export interface ProviderConfig {
  id: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol?: string;
  models?: ModelCapability[];
  inputPrice?: number;
  outputPrice?: number;
  requestTimeoutMs?: number;
}

const PROVIDER_REQUEST_TIMEOUT_MS = 120_000;

interface ChatRunContext {
  cfg: ProviderConfig;
  baseUrl: string;
  protocol: string;
  timeoutMs: number;
  capFor: (model: string) => ModelCapability | undefined;
  explicitRuntime: ExplicitCacheRuntime;
}

function releaseIfExplicitDropped(
  runtime: ExplicitCacheRuntime,
  before: ChatCachePlan | undefined,
  after: ChatCachePlan | null,
): ChatCachePlan | null {
  if (after && before?.explicitResource && !after.explicitResource) {
    void runtime.releasePlan(before).catch(() => {
      /* 释放租约失败不阻塞 400 降级重试 */
    });
  }
  return after;
}

/** 协议级能力声明使用保守值；模型级能力仍由 capabilityFor 覆盖。 */
export function adapterCapabilities(protocol: string = 'openai'): ProviderCapabilities {
  switch (protocol) {
    case 'anthropic':
      return { streaming: true, toolCalls: true, structuredOutput: false, vision: true, cancellation: true };
    case 'ollama':
      return { streaming: true, toolCalls: true, structuredOutput: false, vision: false, cancellation: true };
    default:
      return { streaming: true, toolCalls: true, structuredOutput: true, vision: true, cancellation: true };
  }
}

/** 常见模型价格表（USD / 百万 token；如有出入以 .env 覆盖为准） */
const PRICE_TABLE: Record<string, { in: number; out: number }> = {
  'deepseek-chat': { in: 0.27, out: 1.1 },
  'deepseek-reasoner': { in: 0.55, out: 2.19 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'gpt-4o': { in: 2.5, out: 10 },
  'qwen-plus': { in: 0.4, out: 1.2 },
};

/** 价格来源不明时同一 provider/model 只告警一次（D2：不静默用编造价做成本核算）。 */
const priceGuessWarned = new Set<string>();
function warnOncePriceGuess(who: string, prices: { in: number; out: number }): void {
  if (priceGuessWarned.has(who)) return;
  priceGuessWarned.add(who);
  console.warn(
    `[provider] ${who} 未登记价格，成本统计按估算 ${prices.in}/${prices.out} USD/百万 token 计——` +
      `如需准确成本，请在设置里为该模型填价，或设 <NAME>_PRICE_IN/_PRICE_OUT。`,
  );
}

/** 扫描 .env / 环境变量，自动发现 OpenAI 兼容 Provider */
export function discoverProviders(): ProviderConfig[] {
  const map = new Map<string, ProviderConfig>();
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue;
    const m = key.match(/^([A-Z0-9]+)_(BASE_URL|API_KEY|MODEL|PRICE_IN|PRICE_OUT)$/);
    if (!m || m[1] === 'EMBEDDING') continue;
    const id = m[1].toLowerCase();
    const cfg = map.get(id) ?? { id, baseUrl: '', apiKey: '', model: '' };
    if (m[2] === 'BASE_URL') cfg.baseUrl = value;
    else if (m[2] === 'API_KEY') cfg.apiKey = value;
    else if (m[2] === 'MODEL') cfg.model = value;
    else if (m[2] === 'PRICE_IN') cfg.inputPrice = Number(value);
    else if (m[2] === 'PRICE_OUT') cfg.outputPrice = Number(value);
    map.set(id, cfg);
  }
  return [...map.values()].filter((c) => c.baseUrl && c.apiKey && c.model);
}

/** 估算成本（USD）。
 *  D2 修复：必须按**实际调用的模型**取价。旧实现只用 provider.prices（= provider 默认
 *  模型单价），而 `agent.modelRouting` 会把任务路由到别的模型、failover 也会换模型——
 *  于是"默认 gpt-4o、实调 gpt-4o-mini"这类情况下统计面板与熔断预算都在按错的价格算。
 *  model 省略时退回 provider 级价格（保持旧行为）。 */
export function estimateCost(provider: ProviderDef, input: number, output: number, model?: string): number {
  const p = pricesFor(provider, model);
  if (!p) return 0;
  return (input / 1_000_000) * p.in + (output / 1_000_000) * p.out;
}

/** 按实际调用的模型取价（路由/视觉子调用可能与 provider 默认模型不同） */
export function pricesFor(provider: ProviderDef, model?: string): { in: number; out: number } {
  const cap = model ? provider.models?.find((m) => m.modelId === model) : undefined;
  if (cap) return { in: cap.priceIn, out: cap.priceOut };
  return provider.prices ?? { in: 0, out: 0 };
}

/** 取模型能力（未登记时按目录推断，保证路由永不因缺数据而失败） */
export function capabilityFor(provider: ProviderDef, model?: string): ModelCapability | undefined {
  const id = model ?? provider.defaultModel;
  const known = provider.models?.find((m) => m.modelId === id);
  if (known) return known;
  if (!id) return undefined;
  const c = inferCapabilities(id, provider.id);
  return { modelId: id, ...c, enabled: true, source: 'inferred' };
}

/** 由配置创建 ProviderDef（含流式 chat 实现） */
export function createProvider(cfg: ProviderConfig): ProviderDef {
  const capFor = (model: string): ModelCapability | undefined => cfg.models?.find((m) => m.modelId === model);
  const cap = capFor(cfg.model);
  const tablePrice = PRICE_TABLE[cfg.model];
  // D2：价格来源可追溯——用户显式设定 > 模型登记价 > 内置价表 > 目录推断/兜底。
  // 落到最后一档时价格是**编出来的**（未知模型套 0.3/1.2），统计面板与成本熔断都吃它。
  // 不静默：告警一次并说明如何设真价（清单 D2 的"诚实"要求；数值本身保持原行为，
  // 避免把"本地网关代理付费上游"这类场景误归零——那同样是错的口径）。
  const priceGuessed =
    cfg.inputPrice === undefined && cfg.outputPrice === undefined && cap?.priceIn === undefined && tablePrice === undefined;
  const resolvedPrices = {
    in: cfg.inputPrice ?? cap?.priceIn ?? tablePrice?.in ?? 0.3,
    out: cfg.outputPrice ?? cap?.priceOut ?? tablePrice?.out ?? 1.2,
  };
  if (priceGuessed) {
    warnOncePriceGuess(`${cfg.id}/${cfg.model}`, resolvedPrices);
  }
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
  const protocol = cfg.protocol ?? 'openai';
  const timeoutMs = cfg.requestTimeoutMs ?? PROVIDER_REQUEST_TIMEOUT_MS;
  const explicitRuntime = new ExplicitCacheRuntime({
    providerId: cfg.id,
    protocol,
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
  });
  return {
    id: cfg.id,
    label: cfg.id.toUpperCase(),
    defaultModel: cfg.model,
    protocol,
    capabilities: adapterCapabilities(protocol),
    models: cfg.models,
    prices: resolvedPrices,
    priceSource: priceGuessed ? 'unknown' : cfg.inputPrice !== undefined && cfg.outputPrice !== undefined ? 'configured' : 'catalog',
    outputLimitGuaranteed: true,
    // 两条内置协议适配器都把 toolChoice:'none' 转为协议的 tool_choice 字段（保留 tools 目录以稳住前缀）。
    toolChoiceNone: true,
    chat: (messages, opts) => chatStream({ cfg, baseUrl, protocol, timeoutMs, capFor, explicitRuntime }, messages, opts),
  };
}

/** Provider 流式调用主链：显式缓存 prepare → 协议分发（Gemini/Anthropic 原生 + OpenAI 兼容）→ usage/done。 */
async function* chatStream(ctx: ChatRunContext, messages: LLMMessage[], opts: ChatOptions): AsyncIterable<LLMChunk> {
  const { cfg, baseUrl, protocol, timeoutMs, capFor, explicitRuntime } = ctx;
  const requestSignal = providerRequestSignal(opts.signal, timeoutMs);
  try {
    const modelCap = capFor(opts.model) ?? {
      modelId: opts.model,
      ...inferCapabilities(opts.model, cfg.id),
      enabled: true,
      source: 'inferred',
    };
    // 探测判定不支持原生工具时，两条协议都不发工具 schema——不让模型“看见”它调不动的工具。
    const effectiveOpts = modelCap.tools === false ? { ...opts, tools: undefined } : opts;
    const preparedPlan = await explicitRuntime.prepare({
      model: opts.model,
      messages,
      tools: effectiveOpts.tools,
      plan: effectiveOpts.cachePlan,
    });
    const attemptBase = preparedPlan ? { ...effectiveOpts, cachePlan: preparedPlan } : effectiveOpts;
    if (protocol === 'anthropic') {
      yield* anthropicStream(cfg.id, baseUrl, cfg.apiKey, messages, { ...attemptBase, signal: requestSignal }, timeoutMs, explicitRuntime);
      return;
    }
    if (protocol === 'gemini') {
      yield* geminiStream(cfg.id, baseUrl, cfg.apiKey, messages, { ...attemptBase, signal: requestSignal }, timeoutMs, explicitRuntime);
      return;
    }
    if (process.env.TRACE_LLM_BODY === 'on') {
      const { appendFileSync } = await import('node:fs');
      try {
        appendFileSync('llm-body.log', JSON.stringify(messages) + '\n');
      } catch {
        /* ignore */
      }
    }
    const res = await postWithCacheRetry(attemptBase, {
      url: `${baseUrl}/chat/completions`,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      signal: requestSignal,
      traceLog: 'llm-full.log',
      providerId: cfg.id,
      model: opts.model,
      buildBody: (attemptOpts) =>
        applyExplicitOpenAIBody(
          openAIRequestBody(messages, { ...attemptOpts, signal: requestSignal }, modelCap) as Record<string, unknown>,
          attemptOpts.cachePlan,
        ),
      degrade: (plan, errorText) => releaseIfExplicitDropped(explicitRuntime, plan, degradeOpenAIHints(plan, errorText)),
    });
    if (!res.body) throw new Error('LLM 响应无 body');

    // ---- SSE 流式解析（自研，逐行） ----
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const toolAcc = new Map<number, { id: string; name: string; args: string }>();
    let finished = false;
    // M7：记录是否收到 usage / 累积输出文本（usage 缺失时估算计费用的）
    let usageSeen = false;
    let outText = '';
    let rawReason: string | undefined;

    const flushToolCalls = function* (): Generator<LLMChunk> {
      for (const tc of toolAcc.values()) {
        if (!tc.name) continue;
        yield {
          type: 'tool_call',
          toolCall: {
            id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
            type: 'function',
            function: { name: tc.name, arguments: tc.args },
          },
        };
      }
      toolAcc.clear();
    };
    const processLine = function* (line: string): Generator<LLMChunk> {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') {
        finished = true;
        return;
      }
      try {
        const json = JSON.parse(payload);
        if (typeof json.model === 'string') yield { type: 'model', model: json.model };
        const delta = json.choices?.[0]?.delta;
        if (typeof json.choices?.[0]?.finish_reason === 'string') rawReason = json.choices[0].finish_reason;
        outText += (delta?.content ?? '') + (delta?.reasoning_content ?? delta?.reasoning ?? '');
        if (delta?.content) yield { type: 'delta', text: delta.content };
        // 推理模型思考过程：DeepSeek 系 reasoning_content / OpenAI o1 系 reasoning
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (reasoning) yield { type: 'reasoning', text: reasoning };
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const acc = toolAcc.get(idx) ?? { id: '', name: '', args: '' };
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
            outText += tc.function?.arguments ?? '';
            toolAcc.set(idx, acc);
          }
        }
        if (json.usage) {
          usageSeen = true;
          const u = normalizeUsageDetailed(json.usage as Record<string, unknown>, {
            ...(modelCap.cacheUsageDialect ? { dialect: modelCap.cacheUsageDialect } : {}),
            ...(modelCap.cacheUsagePaths?.length ? { customPaths: modelCap.cacheUsagePaths } : {}),
          });
          yield { type: 'usage', ...usageChunkFields(u) };
        }
      } catch {
        /* 非 JSON 行（keep-alive 等）跳过 */
      }
    };

    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          for (const chunk of processLine(line)) yield chunk;
          if (finished) break;
        }
      }
      // 流结束时 flush 多字节尾字节，并处理没有尾随换行的最后一行（常见于直接关闭的 [DONE]/finish_reason）。
      buf += decoder.decode();
      if (!finished && buf.trim()) {
        for (const chunk of processLine(buf)) yield chunk;
      }
      buf = '';
    } finally {
      await reader.cancel().catch(() => {
        /* fetch abort/流已结束时忽略 */
      });
      reader.releaseLock();
    }
    // Some OpenAI-compatible gateways close after a terminal finish_reason without
    // sending [DONE]. An absent finish_reason still indicates an untrusted partial stream.
    if (!finished && rawReason === undefined) {
      throw new ModelResponseError('STREAM_INTERRUPTED', `LLM 流异常中断 [${cfg.id}]：连接已关闭但未收到 [DONE] 结束标记`);
    }
    yield* flushToolCalls();
    // M7 usage 缺失：按 token 估算计费 + console.warn（成本记 0 会让成本熔断失效——
    // 免费错觉是最危险的错觉；估算仅用于成本核算口径，非精确值）
    if (!usageSeen) {
      const estIn = messages.reduce((total, m) => total + estimateTokens(m.content ?? ''), 0);
      const estOut = estimateTokens(outText);
      console.warn(`[provider:${cfg.id}] 流结束但 usage 缺失，按估算计费（in≈${estIn}, out≈${estOut} tokens）`);
      yield { type: 'usage', input: estIn, output: estOut, estimated: true };
    }
    yield { type: 'done', reason: normalizeFinishReason(rawReason), rawReason };
  } catch (error) {
    if (!opts.signal?.aborted && requestSignal.aborted) {
      throw new ModelResponseError('REQUEST_TIMEOUT', '模型请求超时，已保存的内容保留，可重试或继续任务');
    }
    if (!opts.signal?.aborted && error instanceof Error && error.name === 'AbortError')
      throw new ModelResponseError('STREAM_INTERRUPTED', '模型连接异常中断，已保存的内容保留');
    throw error;
  }
}

/** Anthropic Messages API 原生流式调用（请求组装与事件归约见 anthropic.ts，均已单测）。
 *  与 OpenAI 路径同契约：产出 delta/reasoning/tool_call/usage/done，异常一律抛出交给 failover。 */
async function* anthropicStream(
  providerId: string,
  baseUrl: string,
  apiKey: string,
  messages: LLMMessage[],
  opts: ChatOptions,
  timeoutMs: number,
  explicitRuntime: ExplicitCacheRuntime,
): AsyncGenerator<LLMChunk> {
  const res = await postWithCacheRetry(opts, {
    url: `${baseUrl}/v1/messages`,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    signal: providerRequestSignal(opts.signal, timeoutMs),
    traceLog: 'llm-body.log',
    providerId,
    model: opts.model,
    buildBody: (attemptOpts) =>
      applyExplicitAnthropicBody(
        buildAnthropicBody(opts.model, messages, {
          maxTokens: attemptOpts.maxTokens,
          temperature: attemptOpts.temperature,
          reasoningEffort: attemptOpts.reasoningEffort,
          tools: attemptOpts.tools,
          toolChoice: attemptOpts.toolChoice,
          cachePlan: attemptOpts.cachePlan,
        }) as unknown as Record<string, unknown>,
        attemptOpts.cachePlan,
      ),
    degrade: (plan, errorText) => {
      const next = degradeAnthropicHints(plan, errorText);
      if (next && plan?.explicitResource && !next.explicitResource) {
        void explicitRuntime.releasePlan(plan).catch(() => {
          /* 释放租约失败不阻塞 400 降级重试 */
        });
      }
      return next;
    },
  });
  if (!res.body) throw new Error('LLM 响应无 body');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const st = createAnthropicState();
  let buf = '';
  let outText = '';
  const processLine = function* (line: string): Generator<LLMChunk> {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    if (json.type === 'message_start' && typeof (json.message as { model?: unknown })?.model === 'string')
      yield { type: 'model', model: (json.message as { model: string }).model };
    const delta = json.delta as { text?: string; thinking?: string; partial_json?: string } | undefined;
    outText += delta?.text ?? delta?.thinking ?? delta?.partial_json ?? '';
    for (const chunk of reduceAnthropicEvent(json, st)) yield chunk;
    if (st.errored) throw new Error(`Anthropic 流错误 [${providerId}]: ${st.errored}`);
  };
  try {
    while (!st.finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        for (const chunk of processLine(line)) yield chunk;
        if (st.finished) break;
      }
    }
    // 流结束时 flush 多字节尾字节，并处理没有尾随换行的最后一行（如 message_stop）。
    buf += decoder.decode();
    if (!st.finished && buf.trim()) {
      for (const chunk of processLine(buf)) yield chunk;
    }
    buf = '';
  } finally {
    await reader.cancel().catch(() => {
      /* fetch abort/流已结束时忽略 */
    });
    reader.releaseLock();
  }
  if (!st.finished) throw new ModelResponseError('STREAM_INTERRUPTED', `LLM 流异常中断 [${providerId}]：连接已关闭但未收到 message_stop`);
  const usage = usageChunks(st);
  if (usage.input === 0 && usage.output === 0) {
    const estIn = messages.reduce((total, m) => total + estimateTokens(m.content ?? ''), 0);
    console.warn(`[provider:${providerId}] Anthropic 流未回报 usage，按估算计费（in≈${estIn}）`);
    yield { type: 'usage', input: estIn, output: estimateTokens(outText), estimated: true };
  } else {
    yield usage;
  }
  yield { type: 'done', reason: normalizeFinishReason(st.stopReason), rawReason: st.stopReason };
}

export interface EmbeddingService {
  model: string;
  embed(text: string): Promise<number[]>;
}

/** 若配置了 EMBEDDING_* 环境变量，激活 L1 语义缓存并暴露 embedding 服务 */
export function setupEmbedding(ctx: PluginContext): EmbeddingService | undefined {
  const baseUrl = process.env.EMBEDDING_BASE_URL;
  const apiKey = process.env.EMBEDDING_API_KEY;
  const model = process.env.EMBEDDING_MODEL;
  if (!baseUrl || !apiKey || !model) return undefined;
  const embed = async (text: string): Promise<number[]> =>
    callEmbedding(model, text, async (signal) => {
      // 本地 embedding（本机 Ollama 等）常见，不做私网限制；超时防 L1 查询被无期限网络请求拖住
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, input: text }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Embedding 请求失败 ${res.status}`);
      const json = (await res.json()) as { data: { embedding: number[] }[] };
      return json.data[0]?.embedding ?? [];
    });
  ctx.cache.setEmbeddingFn(embed);
  ctx.logger.info(`L1 语义缓存已激活（${model}）`);
  return { model, embed };
}
