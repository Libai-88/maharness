/**
 * core/chat/provider-anthropic.ts —— Anthropic Messages API 原生流式路径
 * 从 provider.ts 拆出，控制文件与函数体积；请求组装与事件归约仍在 anthropic.ts。
 */
import type { ChatOptions, LLMChunk, LLMMessage } from '../../kernel/plugin-api';
import { ModelResponseError, estimateTokens, normalizeFinishReason } from './agent-runtime';
import {
  buildBody as buildAnthropicBody,
  createStreamState as createAnthropicState,
  flushRemainingAnthropicTools,
  reduceEvent as reduceAnthropicEvent,
  usageChunks,
} from './anthropic';
import { applyExplicitAnthropicBody, type ExplicitCacheRuntime } from './cache/explicit-runtime';
import { postWithCacheRetry } from './cache/provider-request';
import { degradeAnthropicHints } from './cache/request-hints';
import { extractSseDataPayload } from './openai-stream-parser';
import type { RequestGuard } from './request-signal';
import { SseLineDecoder } from './sse-lines';

interface AnthropicStreamInput {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  messages: LLMMessage[];
  opts: ChatOptions;
  explicitRuntime: ExplicitCacheRuntime;
  guard: RequestGuard;
}

interface AnthropicStreamAcc {
  outText: string;
}

function anthropicRequestConfig(input: AnthropicStreamInput) {
  const { providerId, baseUrl, apiKey, messages, opts, explicitRuntime, guard } = input;
  return {
    // 兼容用户填带 /v1 后缀的网关地址：归一去重，避免拼出 /v1/v1/messages 404
    url: `${baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '')}/v1/messages`,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    signal: guard.signal,
    traceLog: 'llm-body.log',
    providerId,
    model: opts.model,
    buildBody: (attemptOpts: Parameters<typeof buildAnthropicBody>[2] & { cachePlan?: ChatOptions['cachePlan'] }) =>
      applyExplicitAnthropicBody(
        buildAnthropicBody(opts.model, messages, attemptOpts) as unknown as Record<string, unknown>,
        attemptOpts.cachePlan,
      ),
    degrade: (plan: Parameters<typeof degradeAnthropicHints>[0], errorText: string) => {
      const next = degradeAnthropicHints(plan, errorText);
      if (next && plan?.explicitResource && !next.explicitResource) {
        void explicitRuntime.releasePlan(plan).catch(() => {
          /* 释放租约失败不阻塞 400 降级重试 */
        });
      }
      return next;
    },
  };
}

function* processAnthropicLine(
  line: string,
  st: ReturnType<typeof createAnthropicState>,
  providerId: string,
  acc: AnthropicStreamAcc,
): Generator<LLMChunk> {
  const payload = extractSseDataPayload(line);
  if (payload === null || !payload) return;
  if (payload === '[DONE]') {
    if (st.stopReason) st.finished = true;
    return;
  }
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return;
  }
  if (json.type === 'message_start' && typeof (json.message as { model?: unknown })?.model === 'string')
    yield { type: 'model', model: (json.message as { model: string }).model };
  const delta = json.delta as { text?: string; thinking?: string; partial_json?: string } | undefined;
  acc.outText += delta?.text ?? delta?.thinking ?? delta?.partial_json ?? '';
  for (const chunk of reduceAnthropicEvent(json, st)) yield chunk;
  if (st.errored) throw new Error(`Anthropic 流错误 [${providerId}]: ${st.errored}`);
}

async function* readAnthropicStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  guard: RequestGuard,
  st: ReturnType<typeof createAnthropicState>,
  providerId: string,
  acc: AnthropicStreamAcc,
): AsyncGenerator<LLMChunk> {
  const lines = new SseLineDecoder();
  try {
    while (!st.finished) {
      const { done, value } = await reader.read();
      guard.touch();
      const batch = done ? lines.finish() : lines.push(value);
      for (const line of batch) {
        for (const chunk of processAnthropicLine(line, st, providerId, acc)) yield chunk;
        if (st.finished) break;
      }
      if (done) break;
    }
    for (const line of lines.finish()) {
      for (const chunk of processAnthropicLine(line, st, providerId, acc)) yield chunk;
    }
  } finally {
    await reader.cancel().catch(() => {
      /* fetch abort/流已结束时忽略 */
    });
    reader.releaseLock();
  }
}

/** Anthropic Messages API 原生流式调用（请求组装与事件归约见 anthropic.ts，均已单测）。
 *  与 OpenAI 路径同契约：产出 delta/reasoning/tool_call/usage/done，异常一律抛出交给 failover。 */
export async function* anthropicStream(input: AnthropicStreamInput): AsyncGenerator<LLMChunk> {
  const { providerId, opts, messages } = input;
  const res = await postWithCacheRetry(opts, anthropicRequestConfig(input));
  if (!res.body) throw new Error('LLM 响应无 body');
  const reader = res.body.getReader();
  const st = createAnthropicState();
  const acc: AnthropicStreamAcc = { outText: '' };
  yield* readAnthropicStream(reader, input.guard, st, providerId, acc);
  if (!st.finished && st.stopReason) st.finished = true;
  yield* flushRemainingAnthropicTools(st);
  if (!st.finished) throw new ModelResponseError('STREAM_INTERRUPTED', `LLM 流异常中断 [${providerId}]：连接已关闭但未收到 message_stop`);
  const usage = usageChunks(st);
  if (usage.input === 0 && usage.output === 0) {
    const estIn = messages.reduce((total, m) => total + estimateTokens(m.content ?? ''), 0);
    console.warn(`[provider:${providerId}] Anthropic 流未回报 usage，按估算计费（in≈${estIn}）`);
    yield { type: 'usage', input: estIn, output: estimateTokens(acc.outText), estimated: true };
  } else {
    yield usage;
  }
  yield { type: 'done', reason: normalizeFinishReason(st.stopReason), rawReason: st.stopReason };
}
