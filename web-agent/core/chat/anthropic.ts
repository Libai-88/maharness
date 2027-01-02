/**
 * core/chat/anthropic.ts —— Anthropic Messages API 适配（纯函数，零网络，可单测）
 * 与 OpenAI 兼容接口的四处实质差异，全部收在这个文件里：
 *  1. system 不是消息，是顶层参数；
 *  2. 消息只有 user/assistant 两 role，且 content 是块数组（text / image / tool_use / tool_result）；
 *  3. max_tokens 必填；工具声明字段名是 input_schema；
 *  4. 流没有 [DONE] 哨兵，靠 message_stop 收尾；token 用量分两处报（message_start 输入、
 *     message_delta 输出），且 cache_read_input_tokens 不计入 input_tokens。
 * 说明：工具轮保留 OpenAI 兼容的 tool/tool_result 消息形态，由这里统一映射成
 * Anthropic 的 tool_use / tool_result 块。
 */
import type { ChatCachePlan, LLMChunk, LLMMessage, ToolCall, ToolDef } from '../../kernel/plugin-api';
import { sortedTools } from './cache/prefix';
import { sanitizeToolSchema } from './tool-schema-compat';
import { applyAnthropicCachePlan, applyMessageStartUsage, type AnthropicCacheControl, type AnthropicSystem } from './anthropic-cache';

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  source?: { type: string; media_type?: string; data?: string; url?: string };
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

/** data URL / http URL → Anthropic image source */
export function imageSource(dataUrl: string): AnthropicContentBlock['source'] | null {
  const m = /^data:([^;,]+)[^,]*,(.*)$/s.exec(dataUrl);
  if (m) return { type: 'base64', media_type: m[1], data: m[2] };
  if (/^https?:\/\//i.test(dataUrl)) return { type: 'url', url: dataUrl };
  return null;
}

function anthropicBlocksFor(m: LLMMessage): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  const text = String(m.content ?? '');
  if (text) blocks.push({ type: 'text', text });
  for (const img of m.images ?? []) {
    const source = imageSource(img);
    if (source) blocks.push({ type: 'image', source });
  }
  for (const tc of m.tool_calls ?? []) {
    let input: unknown = {};
    try {
      input = JSON.parse(tc.function?.arguments || '{}');
    } catch {
      input = { _raw: tc.function?.arguments };
    }
    blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name ?? '', input });
  }
  return blocks;
}

function pushToolResult(out: AnthropicMessage[], m: LLMMessage): void {
  const block: AnthropicContentBlock = { type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content ?? '' };
  const last = out[out.length - 1];
  // tool_result 必须挂在 user 消息里；连续多个工具结果合并进同一条，避免 user/assistant 交替被破坏
  if (last && last.role === 'user' && last.content.some((b) => b.type === 'tool_result')) last.content.push(block);
  else out.push({ role: 'user', content: [block] });
}

function pushAnthropicBlocks(out: AnthropicMessage[], role: 'user' | 'assistant', blocks: AnthropicContentBlock[]): void {
  if (!blocks.length) return;
  const last = out[out.length - 1];
  if (last && last.role === role) last.content.push(...blocks);
  else out.push({ role, content: blocks });
}

/** maharness 消息序列 → Anthropic system + messages（合并同角色、丢弃空块） */
export function mapMessages(messages: LLMMessage[]): { system?: string; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) systemParts.push(String(m.content));
      continue;
    }
    if (m.role === 'tool') {
      pushToolResult(out, m);
      continue;
    }
    pushAnthropicBlocks(out, m.role === 'assistant' ? 'assistant' : 'user', anthropicBlocksFor(m));
  }
  // Anthropic 要求以 user 结尾的提问语义完整：末条若是 assistant（极少见）补一个继续提示
  if (out.length && out[out.length - 1].role === 'assistant') {
    out.push({ role: 'user', content: [{ type: 'text', text: '请继续。' }] });
  }
  return { system: systemParts.join('\n\n') || undefined, messages: out };
}

interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
  cache_control?: AnthropicCacheControl;
}

/** 工具声明：OpenAI function schema → Anthropic input_schema（按名称排序固定前缀） */
export function mapTools(tools: ToolDef[]): AnthropicTool[] {
  return sortedTools(tools).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: sanitizeToolSchema(t.parameters ?? { type: 'object', properties: {} }, 'portable'),
  }));
}

export interface AnthropicRequestBody {
  model: string;
  messages: AnthropicMessage[];
  max_tokens: number;
  system?: AnthropicSystem;
  stream: true;
  temperature?: number;
  tools?: AnthropicTool[];
  tool_choice?: { type: 'auto' | 'none' | 'any' };
  /** 扩展思考预算：low/medium/high 映射到 budget_tokens（Anthropic 最小 1024） */
  thinking?: { type: 'enabled'; budget_tokens: number };
  /** 顶层自动缓存断点（Claude 新版 API）；未知网关 400 时由 compat 降级 */
  cache_control?: AnthropicCacheControl;
}

function anthropicThinkingBudget(effort: 'none' | 'low' | 'medium' | 'high' | undefined, maxTokens: number): number | undefined {
  if (!effort || effort === 'none') return undefined;
  const desired = effort === 'low' ? 1_024 : effort === 'medium' ? 4_096 : 8_192;
  const room = maxTokens - 1_024;
  if (room < 1_024) return undefined;
  return Math.min(desired, room);
}

export function buildBody(
  model: string,
  messages: LLMMessage[],
  opts: {
    maxTokens?: number;
    temperature?: number;
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
    tools?: ToolDef[];
    toolChoice?: 'auto' | 'none';
    cachePlan?: ChatCachePlan;
  },
): AnthropicRequestBody {
  const mapped = mapMessages(messages);
  const maxTokens = opts.maxTokens && opts.maxTokens > 0 ? opts.maxTokens : 4096;
  const body: AnthropicRequestBody = {
    model,
    messages: mapped.messages,
    max_tokens: maxTokens,
    stream: true,
  };
  if (mapped.system) body.system = mapped.system;
  const thinkingBudget = anthropicThinkingBudget(opts.reasoningEffort, maxTokens);
  if (thinkingBudget !== undefined) body.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
  else if (opts.temperature !== undefined) body.temperature = opts.temperature;
  if (opts.tools?.length) {
    body.tools = mapTools(opts.tools);
    if (opts.toolChoice === 'none') body.tool_choice = { type: 'none' };
  }
  applyAnthropicCachePlan(body, opts.cachePlan);
  return body;
}

/** 流解析累加器（每个请求一份） */
export interface AnthropicStreamState {
  stopReason?: string;
  tools: Map<number, { id: string; name: string; json: string }>;
  usage: { input: number; output: number; cachedInput: number; creation: number; creation5m: number; creation1h: number };
  inputReported?: boolean;
  outputReported?: boolean;
  finished: boolean;
  errored: string | null;
}

export function createStreamState(): AnthropicStreamState {
  return {
    tools: new Map(),
    usage: { input: 0, output: 0, cachedInput: 0, creation: 0, creation5m: 0, creation1h: 0 },
    finished: false,
    errored: null,
  };
}

function reduceToolJsonDelta(st: AnthropicStreamState, index: unknown, partialJson: string): void {
  const key = Number(index ?? 0);
  let acc = st.tools.get(key);
  if (!acc) {
    acc = { id: '', name: '', json: '' };
    st.tools.set(key, acc);
  }
  acc.json += partialJson;
}

function reduceContentBlockDelta(st: AnthropicStreamState, json: Record<string, unknown>, out: LLMChunk[]): void {
  const d = (json.delta ?? {}) as Record<string, unknown>;
  if (d.type === 'text_delta' && typeof d.text === 'string') out.push({ type: 'delta', text: d.text });
  else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') out.push({ type: 'reasoning', text: d.thinking });
  else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') reduceToolJsonDelta(st, json.index, d.partial_json);
}

function reduceContentBlockStop(st: AnthropicStreamState, json: Record<string, unknown>, out: LLMChunk[]): void {
  const acc = st.tools.get(Number(json.index ?? 0));
  if (acc?.name) {
    const toolCall: ToolCall = {
      id: acc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      type: 'function',
      function: { name: acc.name, arguments: acc.json || '{}' },
    };
    out.push({ type: 'tool_call', toolCall });
  }
  st.tools.delete(Number(json.index ?? 0));
}

function reduceMessageDelta(st: AnthropicStreamState, json: Record<string, unknown>): void {
  const delta = json.delta as { stop_reason?: string } | undefined;
  if (typeof delta?.stop_reason === 'string') st.stopReason = delta.stop_reason;
  const u = (json.usage ?? {}) as Record<string, unknown>;
  if (typeof u.output_tokens === 'number') {
    st.usage.output = u.output_tokens;
    st.outputReported = true;
  }
}

function reduceMessageStart(st: AnthropicStreamState, json: Record<string, unknown>): void {
  const msg = json.message as Record<string, unknown> | undefined;
  applyMessageStartUsage(st, (msg?.usage ?? {}) as Record<string, unknown>);
}

function reduceContentBlockStart(st: AnthropicStreamState, json: Record<string, unknown>): void {
  const cb = json.content_block as Record<string, unknown> | undefined;
  if (cb?.type === 'tool_use') st.tools.set(Number(json.index ?? 0), { id: String(cb.id ?? ''), name: String(cb.name ?? ''), json: '' });
}

function reduceErrorMessage(st: AnthropicStreamState, json: Record<string, unknown>): void {
  const e = (json.error ?? {}) as Record<string, unknown>;
  st.errored = `${String(e.type ?? 'error')}: ${String(e.message ?? '')}`;
}

/** Anthropic SSE 事件 → maharness LLMChunk（纯归约，不产生副作用） */
export function reduceEvent(json: Record<string, unknown>, st: AnthropicStreamState): LLMChunk[] {
  const out: LLMChunk[] = [];
  switch (json.type) {
    case 'message_start':
      reduceMessageStart(st, json);
      break;
    case 'content_block_start':
      reduceContentBlockStart(st, json);
      break;
    case 'content_block_delta':
      reduceContentBlockDelta(st, json, out);
      break;
    case 'content_block_stop':
      reduceContentBlockStop(st, json, out);
      break;
    case 'message_delta':
      reduceMessageDelta(st, json);
      break;
    case 'message_stop':
      st.finished = true;
      break;
    case 'error':
      reduceErrorMessage(st, json);
      break;
  }
  return out;
}

/** 流结束时兜底：若非标准网关漏发 content_block_stop，补发已收到 name 的残留工具块，避免丢工具调用。 */
export function flushRemainingAnthropicTools(st: AnthropicStreamState): LLMChunk[] {
  const out: LLMChunk[] = [];
  const pending = [...st.tools.entries()].sort((a, b) => a[0] - b[0]);
  st.tools.clear();
  for (const [, acc] of pending) {
    if (!acc.name.trim()) continue;
    out.push({
      type: 'tool_call',
      toolCall: {
        id: acc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        type: 'function',
        function: { name: acc.name, arguments: acc.json || '{}' },
      },
    });
  }
  return out;
}

/** 用量归一：Anthropic 的 input_tokens 不含缓存读写，总输入须三者相加 */
export function usageChunks(st: AnthropicStreamState): Extract<LLMChunk, { type: 'usage' }> {
  const total = st.usage.input + st.usage.cachedInput + st.usage.creation;
  const miss = st.usage.input + st.usage.creation;
  const byTtl: { '5m'?: number; '1h'?: number } = {};
  if (st.usage.creation5m > 0) byTtl['5m'] = st.usage.creation5m;
  if (st.usage.creation1h > 0) byTtl['1h'] = st.usage.creation1h;
  return {
    type: 'usage',
    ...(!st.inputReported || !st.outputReported ? { incomplete: true } : {}),
    input: total,
    output: st.usage.output,
    cachedInput: st.usage.cachedInput || undefined,
    missInput: miss || undefined,
    ...(st.usage.creation > 0 ? { cacheWrite: st.usage.creation } : {}),
    ...(Object.keys(byTtl).length ? { cacheWriteByTtl: byTtl } : {}),
    ...(st.inputReported ? { cacheFeedback: 'reported' as const } : {}),
  };
}
