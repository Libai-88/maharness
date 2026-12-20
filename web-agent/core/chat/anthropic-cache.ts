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

interface CacheableBlock {
  type?: string;
  text?: string;
  content?: unknown;
  cache_control?: AnthropicCacheControl;
}

interface CacheableBody {
  cache_control?: AnthropicCacheControl;
  system?: AnthropicSystem;
  messages: { content: CacheableBlock[] }[];
  tools?: { cache_control?: AnthropicCacheControl }[];
}

/** 跳过 thinking/redacted_thinking、空白 text 与空 tool_result：这些块不能作为有效缓存断点。 */
function isCacheableBlock(block: CacheableBlock | undefined): boolean {
  if (!block) return false;
  if (block.type === 'thinking' || block.type === 'redacted_thinking') return false;
  if (block.type === 'text' && !(block.text ?? '').trim()) return false;
  if (block.type === 'tool_result') {
    if (typeof block.content === 'string') return block.content.trim().length > 0;
    if (Array.isArray(block.content)) return block.content.length > 0;
    return Boolean(block.content);
  }
  return true;
}

/** 消息内最后一个可挂 cache_control 的 block 下标；没有则 -1。 */
export function lastCacheableBlockIndex(blocks: readonly CacheableBlock[]): number {
  for (let index = blocks.length - 1; index >= 0; index--) {
    if (isCacheableBlock(blocks[index])) return index;
  }
  return -1;
}

function cacheControlFor(ttl: ChatCachePlan['ttl'] | undefined): AnthropicCacheControl {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

/**
 * 显式断点：最后消息 → 最后工具 → system → 倒数第二条消息（回看锚点），最多 breakpoints 个。
 * 回看锚点让本轮新增的尾部消息（用户追问/临时上下文）只增量计费，而不是整段重写；
 * thinking 块与空白块会被跳过，避免把断点打在不可缓存位置上。
 */
function applyExplicitBreakpoints(body: CacheableBody, plan: ChatCachePlan): void {
  const control = cacheControlFor(plan.ttl);
  let budget = Math.max(1, Math.min(plan.breakpoints ?? 4, 4));
  const markMessage = (messageIndex: number): boolean => {
    const message = body.messages[messageIndex];
    if (!message) return false;
    const blockIndex = lastCacheableBlockIndex(message.content);
    if (blockIndex < 0) return false;
    message.content[blockIndex].cache_control = control;
    return true;
  };
  const lastIndex = body.messages.length - 1;
  if (budget > 0 && markMessage(lastIndex)) budget--;
  const lastTool = body.tools?.[body.tools.length - 1];
  if (lastTool && budget > 0) {
    lastTool.cache_control = control;
    budget--;
  }
  if (budget > 0 && typeof body.system === 'string' && body.system.length > 0) {
    body.system = [{ type: 'text', text: body.system, cache_control: control }];
    budget--;
  } else if (budget > 0 && Array.isArray(body.system) && body.system.length > 0) {
    body.system[body.system.length - 1].cache_control = control;
    budget--;
  }
  if (budget > 0 && lastIndex >= 1 && markMessage(lastIndex - 1)) budget--;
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
