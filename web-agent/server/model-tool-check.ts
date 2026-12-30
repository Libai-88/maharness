import { createHash, randomUUID } from 'node:crypto';
import type { ProviderRow } from './db';
import type { ProviderStore } from './store/ports';

export interface ModelToolCheck {
  status: 'confirmed' | 'not_confirmed';
  checkedAt: number;
  fingerprint: string;
  reason?: string;
  /** 流式工具调用真实探测（true/false 为已实测；undefined 为未探测或传输失败） */
  streamingToolCalls?: boolean;
  /** 并行工具调用真实探测（语义同上） */
  parallelToolCalls?: boolean;
}

export function modelCheckFingerprint(provider: Pick<ProviderRow, 'baseUrl' | 'protocol' | 'apiKey'>): string {
  return createHash('sha256')
    .update(JSON.stringify([provider.baseUrl, provider.protocol, provider.apiKey]))
    .digest('hex');
}

export interface ToolCheckView {
  status: 'confirmed' | 'not_confirmed' | 'unknown';
  checkedAt?: number;
  reason?: string;
  streamingToolCalls?: boolean;
  parallelToolCalls?: boolean;
}

/** 原生工具调用的持久化判定视图：指纹不一致时视为未检测（模型或地址换过）。 */
export function toolCheckView(
  store: { runs: Pick<ProviderStore['runs'], 'modelToolCheck'> },
  provider: Pick<ProviderRow, 'id' | 'baseUrl' | 'protocol' | 'apiKey'>,
  model: string,
): ToolCheckView {
  const check = store.runs.modelToolCheck(provider.id, model);
  return check?.fingerprint === modelCheckFingerprint(provider)
    ? {
        status: check.status,
        checkedAt: check.checkedAt,
        reason: check.reason,
        ...(typeof check.streamingToolCalls === 'boolean' ? { streamingToolCalls: check.streamingToolCalls } : {}),
        ...(typeof check.parallelToolCalls === 'boolean' ? { parallelToolCalls: check.parallelToolCalls } : {}),
      }
    : { status: 'unknown' as const };
}

/**
 * 运行时工具能力决策：手工配置优先，其次看真实探测结果，未探测才用推断值。
 * 这样 `not_confirmed` 会真正关闭工具面，而不是只在设置页显示。
 */
export function applyToolCheck(source: string | undefined, inferred: boolean, status: 'unknown' | 'confirmed' | 'not_confirmed'): boolean {
  if (source === 'manual') return inferred;
  if (status === 'confirmed') return true;
  if (status === 'not_confirmed') return false;
  return inferred;
}

interface ProbeRequestInput {
  baseUrl: string;
  protocol: string;
  apiKey: string;
  model: string;
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  prompt: string;
}

function buildProbeRequest(input: ProbeRequestInput): {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const { baseUrl, protocol, apiKey, model, name, description, parameters, prompt } = input;
  const base = baseUrl.replace(/\/+$/, '');
  const geminiModel = model.replace(/^models\//, '');
  const messages = [{ role: 'user', content: prompt }];
  const url =
    protocol === 'anthropic'
      ? `${base.replace(/\/v1$/, '')}/v1/messages`
      : protocol === 'gemini'
        ? `${base.replace(/\/v1beta$/i, '').replace(/\/v1$/i, '')}/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`
        : protocol === 'ollama'
          ? `${base.replace(/\/api$/, '')}/api/chat`
          : base.endsWith('/chat/completions')
            ? base
            : `${base}/chat/completions`;
  const body =
    protocol === 'anthropic'
      ? { model, max_tokens: 256, messages, tools: [{ name, description, input_schema: parameters }], tool_choice: { type: 'tool', name } }
      : protocol === 'gemini'
        ? {
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            tools: [{ functionDeclarations: [{ name, description, parameters }] }],
            toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [name] } },
            generationConfig: { maxOutputTokens: 256 },
          }
        : {
            model,
            stream: false,
            messages,
            tools: [{ type: 'function', function: { name, description, parameters } }],
            ...(protocol === 'ollama'
              ? { options: { num_predict: 256 } }
              : { max_tokens: 256, tool_choice: { type: 'function', function: { name } } }),
          };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (protocol === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
  } else if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return { url, headers, body };
}

/** A harmless native tool call confirms observed behavior, not every model capability. */
export function buildModelToolCheck(baseUrl: string, protocol: string, apiKey: string, model: string) {
  const nonce = randomUUID();
  const name = 'confirm_tool_support';
  const parameters = {
    type: 'object',
    properties: { nonce: { type: 'string', enum: [nonce] } },
    required: ['nonce'],
    additionalProperties: false,
  };
  const description = 'Return the supplied nonce without performing any operation.';
  const prompt = `Call ${name} with nonce ${nonce}. Do not answer in text.`;
  const { url, headers, body } = buildProbeRequest({
    baseUrl,
    protocol,
    apiKey,
    model,
    name,
    description,
    parameters,
    prompt,
  });
  const confirm = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const response = value as {
      content?: { type?: string; name?: string; input?: unknown }[];
      message?: { tool_calls?: { function?: { name?: string; arguments?: unknown } }[] };
      choices?: { message?: { tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } }[];
      candidates?: { content?: { parts?: { functionCall?: { name?: string; args?: unknown } }[] } }[];
    };
    const calls =
      protocol === 'anthropic'
        ? (response.content ?? []).filter((item) => item.type === 'tool_use').map((item) => ({ name: item.name, args: item.input }))
        : protocol === 'gemini'
          ? (response.candidates?.[0]?.content?.parts ?? [])
              .filter((part) => part.functionCall)
              .map((part) => ({ name: part.functionCall?.name, args: part.functionCall?.args }))
          : (protocol === 'ollama' ? (response.message?.tool_calls ?? []) : (response.choices?.[0]?.message?.tool_calls ?? [])).map(
              (item) => ({ name: item.function?.name, args: item.function?.arguments }),
            );
    return calls.some((call) => {
      try {
        const args = typeof call.args === 'string' ? JSON.parse(call.args) : call.args;
        return call.name === name && args && typeof args === 'object' && args.nonce === nonce;
      } catch {
        return false;
      }
    });
  };
  return {
    url,
    init: { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) } satisfies RequestInit,
    confirm,
  };
}
