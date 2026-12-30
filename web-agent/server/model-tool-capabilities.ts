/**
 * server/model-tool-capabilities.ts —— 流式工具调用与并行工具调用的真实探测（非推断）
 *
 * 原则：
 *  - 只认真实 HTTP 往返中的结构化工具调用证据；
 *  - HTTP 非 2xx、超时、网络异常等 transport 失败一律返回 undefined（未实测/探测失败），绝不覆盖既有判定；
 *  - 收到 2xx 正常响应但未产出符合契约的工具调用，才记 false。
 */
import { randomUUID } from 'node:crypto';
import { extractSseDataPayload } from './host/adapters/chat';
import { modelCheckFingerprint, type ModelToolCheck } from './model-tool-check';

export type ExtendedToolCaps = { streamingToolCalls?: boolean; parallelToolCalls?: boolean };

export interface ExtendedProbeOptions {
  baseUrl: string;
  protocol: string;
  apiKey: string;
  model: string;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface ToolRunsPort {
  modelToolCheck(provider: string, model: string): ModelToolCheck | undefined;
  saveModelToolCheck(provider: string, model: string, check: ModelToolCheck): void;
}

interface RawCall {
  name: string;
  args: unknown;
}

function joinUrl(baseUrl: string, protocol: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (protocol === 'anthropic') return `${base.replace(/\/v1$/, '')}/v1/messages`;
  if (protocol === 'ollama') return `${base.replace(/\/api$/, '')}/api/chat`;
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
}

function headersFor(apiKey: string, protocol: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' };
  if (protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function parseArgsObject(args: unknown): Record<string, unknown> | null {
  try {
    const v = typeof args === 'string' ? JSON.parse(args) : args;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function anthropicCalls(content: unknown): RawCall[] {
  const list = Array.isArray(content) ? content : [];
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && (x as Record<string, unknown>).type === 'tool_use')
    .map((x) => ({ name: String(x.name ?? ''), args: x.input }));
}

function toolCallsFromMessage(msg: Record<string, unknown> | undefined): RawCall[] {
  const calls = msg && Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  return (calls as Record<string, unknown>[]).map((c) => {
    const fn = (c?.function ?? {}) as Record<string, unknown>;
    return { name: String(fn?.name ?? ''), args: fn?.arguments };
  });
}

/** 解析非流式响应（OpenAI 兼容 / Ollama / Anthropic）中的工具调用列表。 */
export function extractNonStreamCalls(value: unknown, protocol: string): RawCall[] {
  if (!value || typeof value !== 'object') return [];
  const v = value as Record<string, unknown>;
  if (protocol === 'anthropic') return anthropicCalls(v.content);
  if (protocol === 'ollama') return toolCallsFromMessage(v.message as Record<string, unknown> | undefined);
  const choices = Array.isArray(v.choices) ? (v.choices as Record<string, unknown>[]) : [];
  return toolCallsFromMessage(choices[0]?.message as Record<string, unknown> | undefined);
}

function mergeOllamaLine(rawLine: string, acc: Map<number, RawCall>): void {
  const t = rawLine.trim();
  if (!t) return;
  try {
    extractNonStreamCalls(JSON.parse(t), 'ollama').forEach((c, idx) => {
      const prev = acc.get(idx) ?? { name: '', args: '' };
      prev.name += c.name;
      prev.args = typeof prev.args === 'string' && typeof c.args === 'string' ? prev.args + c.args : c.args;
      acc.set(idx, prev);
    });
  } catch {
    /* 非 JSON 行跳过 */
  }
}

function mergeAnthropicLine(line: string, names: Map<number, string>, argsMap: Map<number, string>): void {
  const payload = extractSseDataPayload(line);
  if (!payload || payload === '[DONE]') return;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return;
  }
  const idx = Number(json.index ?? 0);
  if (json.type === 'content_block_start') {
    const cb = (json.content_block ?? {}) as Record<string, unknown>;
    if (cb.type === 'tool_use') names.set(idx, String(cb.name ?? ''));
  } else if (json.type === 'content_block_delta') {
    const d = (json.delta ?? {}) as Record<string, unknown>;
    if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') {
      argsMap.set(idx, (argsMap.get(idx) ?? '') + d.partial_json);
    }
  }
}

function mergeOpenAiStreamLine(line: string, acc: Map<number, { name: string; args: string }>): void {
  const payload = extractSseDataPayload(line);
  if (!payload || payload === '[DONE]') return;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return;
  }
  const choices = Array.isArray(json.choices) ? (json.choices as Record<string, unknown>[]) : [];
  const delta = (choices[0]?.delta ?? {}) as Record<string, unknown>;
  const tcs = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Record<string, unknown>[]) : [];
  tcs.forEach((tc, pos) => {
    const idx = typeof tc.index === 'number' ? tc.index : pos;
    const fn = (tc.function ?? {}) as Record<string, unknown>;
    const cur = acc.get(idx) ?? { name: '', args: '' };
    if (typeof fn.name === 'string' && fn.name && !cur.name.includes(fn.name)) cur.name += fn.name;
    if (typeof fn.arguments === 'string') cur.args += fn.arguments;
    acc.set(idx, cur);
  });
}

/** 解析 OpenAI 兼容 / Ollama / Anthropic 的流式响应文本（SSE 或 NDJSON），重组工具调用分片。 */
export function extractStreamCalls(rawText: string, protocol: string): RawCall[] {
  if (protocol === 'ollama') {
    const acc = new Map<number, RawCall>();
    for (const line of rawText.split(/\r?\n/)) mergeOllamaLine(line, acc);
    return [...acc.values()];
  }
  if (protocol === 'anthropic') {
    const names = new Map<number, string>();
    const argsMap = new Map<number, string>();
    for (const line of rawText.split(/\r?\n/)) mergeAnthropicLine(line, names, argsMap);
    return [...names.entries()].map(([idx, name]) => ({ name, args: argsMap.get(idx) ?? '{}' }));
  }
  const acc = new Map<number, { name: string; args: string }>();
  for (const line of rawText.split(/\r?\n/)) mergeOpenAiStreamLine(line, acc);
  return [...acc.values()];
}

interface StreamProbe {
  url: string;
  body: Record<string, unknown>;
  verifyText: (rawText: string) => boolean;
}

function buildStreamToolProbe(baseUrl: string, protocol: string, model: string): StreamProbe {
  const nonce = randomUUID();
  const name = 'confirm_stream_tool';
  const parameters = {
    type: 'object',
    properties: { nonce: { type: 'string', enum: [nonce] } },
    required: ['nonce'],
    additionalProperties: false,
  };
  const description = `Return the supplied nonce ${nonce} via tool call without any operation.`;
  const prompt = `Call ${name} with nonce ${nonce}. Do not answer in text.`;
  const messages = [{ role: 'user', content: prompt }];
  const fnTool = { type: 'function', function: { name, description, parameters } };
  const body: Record<string, unknown> =
    protocol === 'anthropic'
      ? {
          model,
          max_tokens: 256,
          stream: true,
          messages,
          tools: [{ name, description, input_schema: parameters }],
          tool_choice: { type: 'tool', name },
        }
      : protocol === 'ollama'
        ? { model, stream: true, messages, tools: [fnTool], options: { num_predict: 256 } }
        : { model, stream: true, messages, tools: [fnTool], max_tokens: 256, tool_choice: { type: 'function', function: { name } } };
  return {
    url: joinUrl(baseUrl, protocol),
    body,
    verifyText: (rawText: string) =>
      extractStreamCalls(rawText, protocol).some((c) => {
        const args = parseArgsObject(c.args);
        return c.name === name && !!args && args.nonce === nonce;
      }),
  };
}

interface ParallelProbe {
  url: string;
  body: Record<string, unknown>;
  verifyValue: (value: unknown) => boolean;
}

function buildParallelToolProbe(baseUrl: string, protocol: string, model: string): ParallelProbe {
  const leftCode = randomUUID();
  const rightCode = randomUUID();
  const defs = [
    {
      name: 'check_left_marker',
      description: 'Record the left marker code.',
      parameters: { type: 'object', properties: { leftCode: { type: 'string', enum: [leftCode] } }, required: ['leftCode'] },
    },
    {
      name: 'check_right_marker',
      description: 'Record the right marker code.',
      parameters: { type: 'object', properties: { rightCode: { type: 'string', enum: [rightCode] } }, required: ['rightCode'] },
    },
  ];
  const prompt =
    'Call both check_left_marker (with its leftCode) and check_right_marker (with its rightCode) together in the same response.';
  const messages = [{ role: 'user', content: prompt }];
  const fnTools = defs.map((d) => ({ type: 'function', function: d }));
  const body: Record<string, unknown> =
    protocol === 'anthropic'
      ? {
          model,
          max_tokens: 512,
          stream: false,
          messages,
          tools: defs.map((d) => ({ name: d.name, description: d.description, input_schema: d.parameters })),
          tool_choice: { type: 'auto' },
        }
      : protocol === 'ollama'
        ? { model, stream: false, messages, tools: fnTools, options: { num_predict: 512 } }
        : { model, stream: false, messages, tools: fnTools, max_tokens: 512, tool_choice: 'auto' };
  const hasArgs = (calls: RawCall[], name: string, key: string, expected: string): boolean =>
    calls.some((c) => {
      const a = parseArgsObject(c.args);
      return c.name === name && !!a && a[key] === expected;
    });
  return {
    url: joinUrl(baseUrl, protocol),
    body,
    verifyValue: (value: unknown) => {
      const calls = extractNonStreamCalls(value, protocol);
      return hasArgs(calls, 'check_left_marker', 'leftCode', leftCode) && hasArgs(calls, 'check_right_marker', 'rightCode', rightCode);
    },
  };
}

async function probeOneStreaming(opts: ExtendedProbeOptions, fetchImpl: FetchLike): Promise<boolean | undefined> {
  const protocol = opts.protocol || 'openai';
  if (!['openai', 'ollama', 'anthropic'].includes(protocol)) return undefined;
  try {
    const probe = buildStreamToolProbe(opts.baseUrl, protocol, opts.model);
    const res = await fetchImpl(probe.url, {
      method: 'POST',
      headers: headersFor(opts.apiKey, protocol),
      body: JSON.stringify(probe.body),
      signal: AbortSignal.timeout(35_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return probe.verifyText(await res.text());
  } catch {
    return undefined;
  }
}

async function probeOneParallel(opts: ExtendedProbeOptions, fetchImpl: FetchLike): Promise<boolean | undefined> {
  const protocol = opts.protocol || 'openai';
  if (!['openai', 'ollama', 'anthropic'].includes(protocol)) return undefined;
  try {
    const probe = buildParallelToolProbe(opts.baseUrl, protocol, opts.model);
    const res = await fetchImpl(probe.url, {
      method: 'POST',
      headers: headersFor(opts.apiKey, protocol),
      body: JSON.stringify(probe.body),
      signal: AbortSignal.timeout(35_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return probe.verifyValue(await res.json());
  } catch {
    return undefined;
  }
}

/** 并发执行两项轻量扩展探测；任一 transport 失败对应字段为 undefined（不覆盖历史值）。 */
export async function probeExtendedToolCapabilities(opts: ExtendedProbeOptions): Promise<ExtendedToolCaps> {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((u, i) => fetch(u, i));
  const [streamingToolCalls, parallelToolCalls] = await Promise.all([
    probeOneStreaming(opts, fetchImpl),
    probeOneParallel(opts, fetchImpl),
  ]);
  return {
    ...(typeof streamingToolCalls === 'boolean' ? { streamingToolCalls } : {}),
    ...(typeof parallelToolCalls === 'boolean' ? { parallelToolCalls } : {}),
  };
}

/** 合并新旧扩展能力：同指纹下未重测成功的项保留上次实测结果。 */
export function mergeExtendedToolCheck(check: ModelToolCheck, prev: ModelToolCheck | undefined, extra: ExtendedToolCaps): ModelToolCheck {
  const streaming = extra.streamingToolCalls ?? prev?.streamingToolCalls;
  const parallel = extra.parallelToolCalls ?? prev?.parallelToolCalls;
  return {
    ...check,
    ...(typeof streaming === 'boolean' ? { streamingToolCalls: streaming } : {}),
    ...(typeof parallel === 'boolean' ? { parallelToolCalls: parallel } : {}),
  };
}

/** 主探测完成后执行扩展探测并持久化（transport 失败不覆盖同指纹历史值）。 */
export async function finalizeAndSaveToolCheck(
  store: { runs: ToolRunsPort },
  provider: { id: string; baseUrl: string; protocol: string; apiKey: string },
  model: string,
  baseCheck: ModelToolCheck,
  fetchImpl?: FetchLike,
): Promise<void> {
  const prev = store.runs.modelToolCheck(provider.id, model);
  const extra = await probeExtendedToolCapabilities({
    baseUrl: provider.baseUrl,
    protocol: provider.protocol || 'openai',
    apiKey: provider.apiKey,
    model,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const fingerprint = modelCheckFingerprint(provider);
  store.runs.saveModelToolCheck(
    provider.id,
    model,
    mergeExtendedToolCheck(baseCheck, prev?.fingerprint === fingerprint ? prev : undefined, extra),
  );
}
