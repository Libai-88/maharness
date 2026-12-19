/**
 * core/chat/gemini-stream.ts —— Gemini 原生 generateContent 流式调用（SSE alt=sse）。
 * 显式缓存通过 cachedContent 引用；400 降级会释放远程资源并回落自动缓存重试。
 */
import { estimateTokens, ModelResponseError, normalizeFinishReason } from '../../kernel/core-sdk/model';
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
import { providerRequestSignal } from './request-signal';

async function openGeminiStream(
  providerId: string,
  baseUrl: string,
  apiKey: string,
  messages: LLMMessage[],
  opts: ChatOptions,
  timeoutMs: number,
  explicitRuntime: ExplicitCacheRuntime,
): Promise<Response> {
  const url = `${geminiApiRoot(baseUrl)}/v1beta/models/${encodeURIComponent(geminiModelId(opts.model))}:streamGenerateContent?alt=sse`;
  return postWithCacheRetry(opts, {
    url,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-goog-api-key': apiKey },
    signal: providerRequestSignal(opts.signal, timeoutMs),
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

async function* parseGeminiSse(body: ReadableStream<Uint8Array>, st: ReturnType<typeof createGeminiState>): AsyncGenerator<LLMChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (!st.finishReason) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let json: Record<string, unknown>;
        try {
          json = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          continue;
        }
        yield* reduceGeminiChunk(json, st);
        if (st.finishReason) break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {
      /* fetch abort/流已结束时忽略 */
    });
    reader.releaseLock();
  }
}

export async function* geminiStream(
  providerId: string,
  baseUrl: string,
  apiKey: string,
  messages: LLMMessage[],
  opts: ChatOptions,
  timeoutMs: number,
  explicitRuntime: ExplicitCacheRuntime,
): AsyncGenerator<LLMChunk> {
  const res = await openGeminiStream(providerId, baseUrl, apiKey, messages, opts, timeoutMs, explicitRuntime);
  if (!res.body) throw new Error('LLM 响应无 body');
  const st = createGeminiState();
  let outText = '';
  for await (const chunk of parseGeminiSse(res.body, st)) {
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
}
