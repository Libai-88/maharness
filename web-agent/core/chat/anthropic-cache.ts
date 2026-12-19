/**
 * core/chat/anthropic-cache.ts —— Anthropic 请求缓存断点与流式 usage 解析辅助。
 * 从 anthropic.ts 抽出以守住单文件函数行数/圈复杂度预算。
 */
import type { ChatCachePlan } from '../../kernel/plugin-api';

export interface AnthropicCacheControl {
  type: 'ephemeral';
  ttl?: '1h';
}

export interface AnthropicSystemBlock {
  type: 'text';
  text: string;
  cache_control?: AnthropicCacheControl;
}

export type AnthropicSystem = string | AnthropicSystemBlock[];

interface CacheableBody {
  cache_control?: AnthropicCacheControl;
  system?: AnthropicSystem;
  messages: { content: { cache_control?: AnthropicCacheControl }[] }[];
  tools?: { cache_control?: AnthropicCacheControl }[];
}

function cacheControlFor(ttl: ChatCachePlan['ttl'] | undefined): AnthropicCacheControl {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

/** 显式断点回退：按 message → tool → system 顺序打标（最多 4 个），
 *  system 需转为 content block 数组才能挂 cache_control；默认 4 个时三处都覆盖。 */
function applyExplicitBreakpoints(body: CacheableBody, plan: ChatCachePlan): void {
  const control = cacheControlFor(plan.ttl);
  let budget = Math.max(1, Math.min(plan.breakpoints ?? 4, 4));
  const lastMessage = body.messages[body.messages.length - 1];
  const lastBlock = lastMessage?.content[lastMessage.content.length - 1];
  if (lastBlock && budget > 0) {
    lastBlock.cache_control = control;
    budget--;
  }
  const lastTool = body.tools?.[body.tools.length - 1];
  if (lastTool && budget > 0) {
    lastTool.cache_control = control;
    budget--;
  }
  if (budget > 0 && typeof body.system === 'string' && body.system.length > 0) {
    body.system = [{ type: 'text', text: body.system, cache_control: control }];
  } else if (budget > 0 && Array.isArray(body.system) && body.system.length > 0) {
    body.system[body.system.length - 1].cache_control = control;
  }
}

/** 按 cachePlan 给 Anthropic 请求体加顶层级缓存或显式断点。 */
export function applyAnthropicCachePlan(body: CacheableBody, plan: ChatCachePlan | undefined): void {
  if (!plan || plan.disabledHints?.includes('all')) return;
  if (plan.anthropicMode === 'top-level') body.cache_control = cacheControlFor(plan.ttl);
  else if (plan.anthropicMode === 'explicit') applyExplicitBreakpoints(body, plan);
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
