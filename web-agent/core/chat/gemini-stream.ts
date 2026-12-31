/**
 * core/chat/gemini-stream.ts —— Gemini 原生 generateContent 流式调用（SSE alt=sse）。
 * 显式缓存通过 cachedContent 引用；400 降级会释放远程资源并回落自动缓存重试。
 */
import { estimateTokens, ModelResponseError, normalizeFinishReason } from './agent-runtime';
// 共享第一方 model SDK 原语转口：供 openai-stream-parser 复用同一 ModelResponseError 类引用且不新增 core-sdk 依赖文件数
export { estimateTokens, ModelResponseError, normalizeFinishReason };
import type { ChatOptions, LLMChunk, LLMMessage } from '../../kernel/plugin-api';
import {
  buildGeminiBody,
  createStreamState as createGeminiState,
  geminiApiRoot,
  geminiFinishReason,
  geminiModelId,
  geminiUsageChunk,
  reduceGeminiChunk,
} from './gemini';
import type { ExplicitCacheRuntime } from './cache/explicit-runtime';
import { degradeGeminiHints } from './cache/request-hints';
import { postWithCacheRetry } from './cache/provider-request';
import { createRequestGuard, type RequestGuard } from './request-signal';
import { SseLineDecoder } from './sse-lines';
import { extractSseDataPayload } from './openai-stream-parser';

async function openGeminiStream(
  providerId: string,
  baseUrl: string,
  apiKey: string,
  messages: LLMMessage[],
  opts: ChatOptions,
  guard: RequestGuard,
  explicitRuntime: ExplicitCacheRuntime,
): Promise<Response> {
  const url = `${geminiApiRoot(baseUrl)}/v1beta/models/${encodeURIComponent(geminiModelId(opts.model))}:streamGenerateContent?alt=sse`;
  return postWithCacheRetry(opts, {
    url,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-goog-api-key': apiKey },
    signal: guard.signal,
    traceLog: 'llm-body.log',
    providerId,
    model: opts.model,
    buildBody: (attemptOpts) =>
      buildGeminiBody(opts.model, messages, {
        maxTokens: attemptOpts.maxTokens,
        temperature: attemptOpts.temperature,
        reasoningEffort: attemptOpts.reasoningEffort,
        tools: attemptOpts.tools,
        toolChoice: attemptOpts.toolChoice,
        cachePlan: attemptOpts.cachePlan,
        responseFormat: attemptOpts.responseFormat,
      }),
    degrade: (plan, errorText) => {
      const next = degradeGeminiHints(plan, errorText);
      if (next && plan?.explicitResource && !next.explicitResource) {
        void explicitRuntime.releasePlan(plan).catch(() => {
          /* 释放租约失败不阻塞 400 降级重试 */
        });
      }
      return next;
    },
  });
}

function chunkText(chunk: LLMChunk): string {
  if (chunk.type === 'delta' || chunk.type === 'reasoning') return chunk.text;
  return chunk.type === 'tool_call' ? chunk.toolCall.function.arguments : '';
}

function* reduceGeminiLine(line: string, st: ReturnType<typeof createGeminiState>): Generator<LLMChunk> {
  const payload = extractSseDataPayload(line);
  if (!payload || payload === '[DONE]') return;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return;
  }
  yield* reduceGeminiChunk(json, st);
}

async function* parseGeminiSse(
  body: ReadableStream<Uint8Array>,
  st: ReturnType<typeof createGeminiState>,
  guard: RequestGuard,
): AsyncGenerator<LLMChunk> {
  const reader = body.getReader();
  const decoder = new SseLineDecoder();
  try {
    // 收到 finishReason 后仍继续读至连接结束或 [DONE]，避免丢失网关最后补发的独立 usage chunk；
    // 行缓冲统一交给 SseLineDecoder，流结束时 flush 无换行的最后一行。
    while (true) {
      const { done, value } = await reader.read();
      guard.touch();
      const lines = done ? decoder.finish() : decoder.push(value);
      for (const line of lines) {
        if (extractSseDataPayload(line)?.trim() === '[DONE]') {
          yield* flushGeminiTail(decoder.finish(), st);
          return;
        }
        yield* reduceGeminiLine(line, st);
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {
      /* fetch abort/流已结束时忽略 */
    });
    reader.releaseLock();
  }
}

function* flushGeminiTail(lines: string[], st: ReturnType<typeof createGeminiState>): Generator<LLMChunk> {
  for (const line of lines) yield* reduceGeminiLine(line, st);
}

export async function* geminiStream(
  providerId: string,
  baseUrl: string,
  apiKey: string,
  messages: LLMMessage[],
  opts: ChatOptions,
  timeoutMs: number,
  explicitRuntime: ExplicitCacheRuntime,
  sharedGuard?: RequestGuard,
): AsyncGenerator<LLMChunk> {
  const guard = sharedGuard ?? createRequestGuard(opts.signal, timeoutMs);
  try {
    const res = await openGeminiStream(providerId, baseUrl, apiKey, messages, opts, guard, explicitRuntime);
    if (!res.body) throw new Error('LLM 响应无 body');
    guard.touch();
    const st = createGeminiState();
    let outText = '';
    for await (const chunk of parseGeminiSse(res.body, st, guard)) {
      outText += chunkText(chunk);
      yield chunk;
    }
    if (!st.finishReason) {
      throw new ModelResponseError('STREAM_INTERRUPTED', `LLM 流异常中断 [${providerId}]：连接已关闭但未收到 finishReason`);
    }
    const usage = geminiUsageChunk(st);
    if (!usage) {
      const estIn = messages.reduce((total, m) => total + estimateTokens(m.content ?? ''), 0);
      console.warn(`[provider:${providerId}] Gemini 流未回报 usage，按估算计费（in≈${estIn}）`);
      yield { type: 'usage', input: estIn, output: estimateTokens(outText), estimated: true };
    } else {
      yield usage;
    }
    const rawReason = geminiFinishReason(st);
    yield { type: 'done', reason: normalizeFinishReason(rawReason), rawReason };
  } finally {
    if (!sharedGuard) guard.dispose();
  }
}
