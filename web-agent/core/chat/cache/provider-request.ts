/**
 * core/chat/cache/provider-request.ts —— 带缓存提示 400/422 自动降级的统一 POST 请求。
 * 两条内置协议（OpenAI 兼容 / Anthropic）共用：先按 cachePlan 发提示，被 400 拒绝就剥一层重试，最多 4 次。
 */
import type { ChatCachePlan, ChatOptions } from '../../../kernel/plugin-api';
import { LLMHttpError, parseRetryAfterMs } from '../provider-health';
import { rememberDisabledHint } from './request-hints';

interface CacheRetryRequest {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  traceLog?: string;
  providerId: string;
  model: string;
  buildBody: (opts: ChatOptions) => object;
  degrade: (plan: ChatCachePlan | undefined, errorText: string) => ChatCachePlan | null;
  /** 识别被 400/422 点名的可选请求体字段；返回字段名则在后续重试中删除并记住。 */
  repairBody?: (body: object, errorText: string) => string | null;
  onFieldDropped?: (field: string) => void;
}

async function traceBody(traceLog: string | undefined, body: object): Promise<void> {
  if (!traceLog || process.env.TRACE_LLM_BODY !== 'on') return;
  const { appendFileSync } = await import('node:fs');
  try {
    appendFileSync(traceLog, `${JSON.stringify(body)}\n`);
  } catch {
    /* ignore */
  }
}

function rememberNewHints(providerId: string, model: string, before: ChatCachePlan, after: ChatCachePlan): void {
  const already = new Set(before.disabledHints ?? []);
  for (const hint of after.disabledHints ?? []) {
    if (!already.has(hint) && hint !== 'all') rememberDisabledHint(providerId, model, hint);
  }
}

function httpFailure(providerId: string, status: number, text: string, retryAfter: string | null): LLMHttpError {
  return new LLMHttpError(status, `LLM 请求失败 [${providerId}] ${status}: ${text.slice(0, 400)}`, parseRetryAfterMs(retryAfter));
}

/** 发送请求；若 400/422 且缓存提示可降级则剥一层继续重试；可选字段被拒也会去掉后重试。 */
export async function postWithCacheRetry(initialOpts: ChatOptions, request: CacheRetryRequest): Promise<Response> {
  let attemptOpts = initialOpts;
  let lastFailure: { status: number; text: string; retryAfter: string | null } | undefined;
  const droppedFields = new Set<string>();
  for (let attempt = 0; attempt < 7; attempt++) {
    const built = request.buildBody(attemptOpts) as Record<string, unknown>;
    const body: object = { ...built };
    for (const field of droppedFields) delete (body as Record<string, unknown>)[field];
    await traceBody(request.traceLog, body);
    const candidate = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (candidate.ok) return candidate;
    const text = await candidate.text().catch(() => '');
    // 除标准 400 外，部分网关/框架对未知请求字段返回 422 Unprocessable Entity；仅在错误明确命中
    // 缓存提示/思考强度/可选字段时才降级重试，其它 422 校验错误原样抛出，避免掩盖请求体问题。
    if (candidate.status !== 400 && candidate.status !== 422)
      throw httpFailure(request.providerId, candidate.status, text, candidate.headers.get('retry-after'));
    const plan = attemptOpts.cachePlan;
    const degraded = plan ? request.degrade(plan, text) : null;
    if (plan && degraded) {
      rememberNewHints(request.providerId, request.model, plan, degraded);
      lastFailure = { status: candidate.status, text, retryAfter: candidate.headers.get('retry-after') };
      attemptOpts = { ...attemptOpts, cachePlan: degraded };
      continue;
    }
    // 思考强度字段被旧网关/模型拒绝：剥掉本次字段重试，并记住该路由不再下发。
    if (attemptOpts.reasoningEffort && /reasoning|thinking|thought|budget_tokens/i.test(text)) {
      rememberDisabledHint(request.providerId, request.model, 'reasoningEffort');
      lastFailure = { status: candidate.status, text, retryAfter: candidate.headers.get('retry-after') };
      attemptOpts = { ...attemptOpts, reasoningEffort: undefined };
      continue;
    }
    // 第三方网关对 stream_options / tool_choice / response_format / temperature 等可选字段挑剔：
    // 只删除错误点名的字段并记住，不重发同一份必然失败的请求。
    const rejectedField = request.repairBody?.(body, text) ?? null;
    if (rejectedField && !droppedFields.has(rejectedField)) {
      droppedFields.add(rejectedField);
      request.onFieldDropped?.(rejectedField);
      lastFailure = { status: candidate.status, text, retryAfter: candidate.headers.get('retry-after') };
      continue;
    }
    throw httpFailure(request.providerId, candidate.status, text, candidate.headers.get('retry-after'));
  }
  const last = lastFailure ?? { status: 0, text: '缓存降级重试次数用尽', retryAfter: null };
  throw httpFailure(request.providerId, last.status, last.text, last.retryAfter);
}
