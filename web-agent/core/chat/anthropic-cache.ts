/**
 * core/chat/anthropic-cache.ts —— Anthropic 请求缓存断点与流式 usage 解析辅助。
 * 从 anthropic.ts 抽出以守住单文件函数行数/圈复杂度预算。
 */
import type { ChatCachePlan } from '../../kernel/plugin-api';

export interface AnthropicCacheControl {
  type: 'ephemeral';
  ttl?: '1h';
}

interface CacheableBody {
  cache_control?: AnthropicCacheControl;
  messages: { content: { cache_control?: AnthropicCacheControl }[] }[];
  tools?: { cache_control?: AnthropicCacheControl }[];
}

function cacheControlFor(ttl: ChatCachePlan['ttl'] | undefined): AnthropicCacheControl {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

/** 显式断点回退：把缓存标记放在最后一个消息块与最后一个工具上（最多 2 个，保守）。 */
function applyExplicitBreakpoints(body: CacheableBody, ttl: ChatCachePlan['ttl'] | undefined): void {
  const control = cacheControlFor(ttl);
  const lastMessage = body.messages[body.messages.length - 1];
  const lastBlock = lastMessage?.content[lastMessage.content.length - 1];
  if (lastBlock) lastBlock.cache_control = control;
  const lastTool = body.tools?.[body.tools.length - 1];
  if (lastTool) lastTool.cache_control = control;
}

/** 按 cachePlan 给 Anthropic 请求体加顶层级缓存或显式断点。 */
export function applyAnthropicCachePlan(body: CacheableBody, plan: ChatCachePlan | undefined): void {
  if (!plan || plan.disabledHints?.includes('all')) return;
  if (plan.anthropicMode === 'top-level') body.cache_control = cacheControlFor(plan.ttl);
  else if (plan.anthropicMode === 'explicit') applyExplicitBreakpoints(body, plan.ttl);
}

interface UsageState {
  usage: { input: number; cachedInput: number; creation: number; creation5m: number; creation1h: number };
  inputReported?: boolean;
}

/** 解析 message_start usage（含 cache_creation 5m/1h 写入明细）。 */
export function applyMessageStartUsage(st: UsageState, u: Record<string, unknown>): void {
  st.inputReported = typeof u.input_tokens === 'number';
  st.usage.input = Number(u.input_tokens ?? 0) || 0;
  st.usage.cachedInput = Number(u.cache_read_input_tokens ?? 0) || 0;
  st.usage.creation = Number(u.cache_creation_input_tokens ?? 0) || 0;
  const detail = u.cache_creation as Record<string, unknown> | undefined;
  if (!detail || typeof detail !== 'object') return;
  st.usage.creation5m = Number(detail.ephemeral_5m_input_tokens ?? 0) || 0;
  st.usage.creation1h = Number(detail.ephemeral_1h_input_tokens ?? 0) || 0;
  if (st.usage.creation === 0) st.usage.creation = st.usage.creation5m + st.usage.creation1h;
}
