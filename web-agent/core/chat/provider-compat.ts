/**
 * core/chat/provider-compat.ts —— 全供应商兼容层在 provider 主链上的装配辅助。
 * 从 provider.ts 拆出，避免主链文件膨胀；只做画像适配、协议分发与 OpenAI 请求体钩子。
 */
import { resolveCompatProfile } from '../../contracts/compat-profile';
import type { ResolvedCompatProfile } from '../../contracts/compat-profile';
import type { ChatOptions, LLMChunk, LLMMessage, ModelCapability } from '../../kernel/plugin-api';
import { type ExplicitCacheRuntime, applyExplicitOpenAIBody } from './cache/explicit-runtime';
import { disabledHintsFor, rememberDisabledHint } from './cache/request-hints';
import { geminiStream } from './gemini-stream';
import { openAIRequestBody } from './openai-body';
import type { ProviderConfig } from './provider';
import { anthropicStream } from './provider-anthropic';
import type { createRequestGuard } from './request-signal';
import { adaptMessagesForCompat, adaptToolsForCompat, pickRejectedBodyField } from './tool-schema-compat';

export function compatChatInput(
  protocol: string,
  cfg: ProviderConfig,
  model: string,
  messages: LLMMessage[],
  modelCap: ModelCapability,
  effectiveOpts: ChatOptions,
) {
  const compat = resolveCompatProfile(protocol, cfg.id, model, modelCap.compatProfile);
  const adapted = adaptToolsForCompat(effectiveOpts.tools, compat);
  return {
    compat,
    adaptedMessages: adaptMessagesForCompat(messages, adapted.originalToExposed),
    requestOpts: adapted.tools.length ? { ...effectiveOpts, tools: adapted.tools } : effectiveOpts,
    exposedToOriginal: adapted.exposedToOriginal,
  };
}

export async function traceLLMBody(messages: LLMMessage[]): Promise<void> {
  if (process.env.TRACE_LLM_BODY !== 'on') return;
  const { appendFileSync } = await import('node:fs');
  try {
    appendFileSync('llm-body.log', JSON.stringify(messages) + '\n');
  } catch {
    /* ignore */
  }
}

export function disabledBodyFieldsOf(providerId: string, model: string): Set<string> {
  const fields = new Set<string>();
  for (const hint of disabledHintsFor(providerId, model)) {
    if (hint.startsWith('body:')) fields.add(hint.slice('body:'.length));
  }
  return fields;
}

export function openAIRequestHooks(
  cfg: ProviderConfig,
  model: string,
  messages: LLMMessage[],
  modelCap: ModelCapability,
  compat: ResolvedCompatProfile,
  requestSignal: AbortSignal,
  disabledBodyFields: Set<string>,
) {
  return {
    buildBody: (attemptOpts: ChatOptions): Record<string, unknown> => {
      const body = applyExplicitOpenAIBody(
        openAIRequestBody(messages, { ...attemptOpts, signal: requestSignal }, modelCap, compat) as Record<string, unknown>,
        attemptOpts.cachePlan,
      );
      for (const field of disabledBodyFields) delete body[field];
      return body;
    },
    repairBody: (body: object, errorText: string) => pickRejectedBodyField(body as Record<string, unknown>, errorText),
    onFieldDropped: (field: string) => {
      disabledBodyFields.add(field);
      rememberDisabledHint(cfg.id, model, `body:${field}`);
    },
  };
}

export function nativeProtocolStream(
  protocol: string,
  cfg: ProviderConfig,
  baseUrl: string,
  timeoutMs: number,
  messages: LLMMessage[],
  attemptBase: ChatOptions,
  requestSignal: AbortSignal,
  explicitRuntime: ExplicitCacheRuntime,
  guard: ReturnType<typeof createRequestGuard>,
): AsyncIterable<LLMChunk> | undefined {
  if (protocol === 'anthropic') {
    return anthropicStream({
      providerId: cfg.id,
      baseUrl,
      apiKey: cfg.apiKey,
      messages,
      opts: { ...attemptBase, signal: requestSignal },
      explicitRuntime,
      guard,
    });
  }
  if (protocol === 'gemini') {
    return geminiStream(
      cfg.id,
      baseUrl,
      cfg.apiKey,
      messages,
      { ...attemptBase, signal: requestSignal },
      timeoutMs,
      explicitRuntime,
      guard,
    );
  }
  return undefined;
}
