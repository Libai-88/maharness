/**
 * core/chat/gemini.ts —— Gemini 原生 generateContent 协议适配（纯函数，零网络，可单测）。
 * 仅用于 protocol='gemini' 的原生端点：请求走 `/v1beta/models/{model}:streamGenerateContent?alt=sse`，
 * 显式缓存通过 `cachedContent` 引用 `cachedContents/*` 资源；不把 cachedContents 伪造进 OpenAI 兼容层。
 */
import type { ChatCachePlan, LLMChunk, LLMMessage, ResponseFormat, ToolCall, ToolDef } from '../../kernel/plugin-api';
import { normalizeUsageDetailed, usageChunkFields } from './cache/usage';
import { sortedTools } from './cache/prefix';
import { sanitizeToolSchema } from './tool-schema-compat';

interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType: string; data: string };
  fileData?: { fileUri: string };
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiRequestBody {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: { functionDeclarations: Record<string, unknown>[] }[];
  toolConfig?: { functionCallingConfig: { mode: 'NONE' | 'AUTO' | 'ANY'; allowedFunctionNames?: string[] } };
  generationConfig: Record<string, unknown>;
  cachedContent?: string;
}

interface GeminiStreamState {
  model?: string;
  finishReason?: string;
  usage?: Record<string, unknown>;
  toolCount: number;
  hasToolCall: boolean;
  received: boolean;
}

/** Gemini 原生端点根：接受裸域名或带 /v1beta、/v1 的 Base URL，统一归一后拼 /v1beta/... */
export function geminiApiRoot(baseUrl: string): string {
  return baseUrl
    .replace(/\/+$/, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/v1$/i, '');
}

/** 模型名去掉 models/ 前缀后按段编码（保留 Gemini 模型名里的 / 仅作路径段安全编码）。 */
export function geminiModelId(model: string): string {
  return model.replace(/^models\//, '').trim();
}

function geminiImagePart(url: string): GeminiPart | null {
  const dataUrl = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (dataUrl) return { inlineData: { mimeType: dataUrl[1], data: dataUrl[2] } };
  if (/^https?:\/\//i.test(url)) return { fileData: { fileUri: url } };
  return null;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { _raw: raw };
  } catch {
    return { _raw: raw };
  }
}

function toolResponseObject(content: string | null | undefined): Record<string, unknown> {
  const text = String(content ?? '');
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { content: parsed };
  } catch {
    return { content: text };
  }
}

function toolCallParts(m: LLMMessage, toolNames: Map<string, string>): GeminiPart[] {
  return (m.tool_calls ?? []).map((tc) => {
    if (tc.id) toolNames.set(tc.id, tc.function?.name ?? '');
    return { functionCall: { name: tc.function?.name ?? '', args: parseArgs(tc.function?.arguments) } };
  });
}

function toolResponsePart(m: LLMMessage, toolNames: Map<string, string>): GeminiPart {
  const name = toolNames.get(m.tool_call_id ?? '') ?? (m.tool_call_id || 'tool_response');
  return { functionResponse: { name, response: toolResponseObject(m.content) } };
}

function messageParts(m: LLMMessage, toolNames: Map<string, string>): GeminiPart[] {
  const parts: GeminiPart[] = [];
  if (m.content && m.role !== 'tool') parts.push({ text: String(m.content) });
  for (const img of m.images ?? []) {
    const part = geminiImagePart(img);
    if (part) parts.push(part);
  }
  parts.push(...toolCallParts(m, toolNames));
  if (m.role === 'tool') parts.push(toolResponsePart(m, toolNames));
  return parts;
}

/** maharness 消息序列 → Gemini systemInstruction + contents（同角色合并、丢弃空内容）。 */
export function mapGeminiMessages(messages: LLMMessage[]): {
  systemInstruction?: { parts: { text: string }[] };
  contents: GeminiContent[];
} {
  const systemParts: string[] = [];
  const contents: GeminiContent[] = [];
  const toolNames = new Map<string, string>();
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) systemParts.push(String(m.content));
      continue;
    }
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const parts = messageParts(m, toolNames);
    if (!parts.length) continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  }
  if (contents.length && contents[contents.length - 1].role === 'model') {
    contents.push({ role: 'user', parts: [{ text: '请继续。' }] });
  }
  if (!contents.length) contents.push({ role: 'user', parts: [{ text: '请继续。' }] });
  const system = systemParts.join('\n\n');
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  };
}

/** 工具声明：OpenAI function schema → Gemini functionDeclarations（按名称排序固定前缀）。 */
export function mapGeminiTools(tools: ToolDef[]): { functionDeclarations: Record<string, unknown>[] }[] {
  if (!tools.length) return [];
  return [
    {
      functionDeclarations: sortedTools(tools).map((t) => ({
        name: t.name,
        description: t.description,
        parameters: sanitizeToolSchema(t.parameters ?? { type: 'object', properties: {} }, 'minimal'),
      })),
    },
  ];
}

function geminiThinkingConfig(model: string, effort: 'none' | 'low' | 'medium' | 'high' | undefined): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  if (effort === 'none') return { thinkingBudget: 0 };
  if (/gemini-3/i.test(model)) return { thinkingLevel: effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : 'high' };
  const budget = effort === 'low' ? 1_024 : effort === 'medium' ? 4_096 : 16_384;
  return { thinkingBudget: budget };
}

function generationConfigFor(
  model: string,
  opts: {
    maxTokens?: number;
    temperature?: number;
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
    responseFormat?: ResponseFormat;
  },
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    maxOutputTokens: opts.maxTokens && opts.maxTokens > 0 ? opts.maxTokens : 4096,
  };
  if (opts.temperature !== undefined) config.temperature = opts.temperature;
  if (opts.responseFormat?.type === 'json_object') config.responseMimeType = 'application/json';
  if (opts.responseFormat?.type === 'json_schema') {
    config.responseMimeType = 'application/json';
    config.responseSchema = sanitizeToolSchema(opts.responseFormat.schema, 'minimal');
  }
  const thinking = geminiThinkingConfig(model, opts.reasoningEffort);
  if (thinking) config.thinkingConfig = thinking;
  return config;
}

/** Gemini 显式缓存载荷：只缓存稳定 systemInstruction 与工具声明，动态 contents 每次现发。 */
export function buildGeminiCachePayload(
  messages: LLMMessage[],
  tools?: ToolDef[],
): { systemInstruction?: { parts: { text: string }[] }; tools?: { functionDeclarations: Record<string, unknown>[] }[] } | null {
  const { systemInstruction } = mapGeminiMessages(messages);
  const mappedTools = tools?.length ? mapGeminiTools(tools) : undefined;
  if (!systemInstruction && !mappedTools?.length) return null;
  return { ...(systemInstruction ? { systemInstruction } : {}), ...(mappedTools ? { tools: mappedTools } : {}) };
}

/** 构造 Gemini generateContent 请求体；有显式资源 id 时用 cachedContent 引用并省略已缓存段。 */
export function buildGeminiBody(
  model: string,
  messages: LLMMessage[],
  opts: {
    maxTokens?: number;
    temperature?: number;
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
    tools?: ToolDef[];
    toolChoice?: 'auto' | 'none';
    cachePlan?: ChatCachePlan;
    responseFormat?: ResponseFormat;
  },
): GeminiRequestBody {
  const mapped = mapGeminiMessages(messages);
  void model;
  const plan = opts.cachePlan;
  const useCached = Boolean(plan?.explicitResource && plan.explicitFamily === 'gemini' && plan.explicitResourceId);
  const body: GeminiRequestBody = {
    contents: mapped.contents,
    generationConfig: generationConfigFor(model, opts),
  };
  if (useCached) {
    body.cachedContent = plan?.explicitResourceId;
    return body;
  }
  if (mapped.systemInstruction) body.systemInstruction = mapped.systemInstruction;
  if (opts.tools?.length) {
    body.tools = mapGeminiTools(opts.tools);
    if (opts.toolChoice === 'none') body.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
  }
  return body;
}

export function createStreamState(): GeminiStreamState {
  return { toolCount: 0, hasToolCall: false, received: false };
}

/** Gemini SSE JSON 块 → maharness LLMChunk（usage 只在结束时由 geminiUsageChunk 统一产出）。 */
export function reduceGeminiChunk(json: Record<string, unknown>, st: GeminiStreamState): LLMChunk[] {
  const out: LLMChunk[] = [];
  st.received = true;
  if (typeof json.modelVersion === 'string') {
    st.model = json.modelVersion;
    out.push({ type: 'model', model: json.modelVersion });
  }
  if (json.usageMetadata && typeof json.usageMetadata === 'object') {
    st.usage = json.usageMetadata as Record<string, unknown>;
  }
  const candidate = Array.isArray(json.candidates) ? (json.candidates[0] as Record<string, unknown> | undefined) : undefined;
  const content = candidate?.content as { parts?: GeminiPart[] } | undefined;
  for (const part of content?.parts ?? []) {
    if (typeof part.text === 'string' && part.text) {
      out.push(part.thought === true ? { type: 'reasoning', text: part.text } : { type: 'delta', text: part.text });
    }
    if (part.functionCall && typeof part.functionCall.name === 'string') {
      const args = part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {};
      const toolCall: ToolCall = {
        id: `call_${st.toolCount}`,
        type: 'function',
        function: { name: part.functionCall.name, arguments: JSON.stringify(args) },
      };
      st.toolCount++;
      st.hasToolCall = true;
      out.push({ type: 'tool_call', toolCall });
    }
  }
  if (typeof candidate?.finishReason === 'string') {
    st.finishReason = candidate.finishReason;
  }
  return out;
}

export function geminiFinishReason(st: GeminiStreamState): string | undefined {
  if (!st.finishReason) return undefined;
  if (st.hasToolCall && st.finishReason === 'STOP') return 'tool_calls';
  return st.finishReason;
}

export function geminiUsageChunk(st: GeminiStreamState): Extract<LLMChunk, { type: 'usage' }> | undefined {
  if (!st.usage) return undefined;
  const normalized = normalizeUsageDetailed({ usageMetadata: st.usage }, { dialect: 'gemini' });
  if (normalized.input === 0 && normalized.output === 0) return undefined;
  return { type: 'usage', ...usageChunkFields(normalized) };
}
