/**
 * kernel/tokens.ts —— token 估算工具（core 与 server 共用）
 * 粗略估算：中文字符 ≈ 1 token，其他字符按符号密度 ≈ 3~4 字符 1 token。
 * 用于上下文预算管理、L3 前缀缓存统计等场景（非精确计费，仅近似） */

/** 未配置时的上下文窗口默认值：执行器、上下文装配与统计共用同一口径。 */
export const DEFAULT_CONTEXT_TOKENS = 60_000;

const SYMBOL_TABLE = new Uint8Array(128);
for (const char of '{}[]()<>;:,&|=!+-*/\\\'"`@#$%^~?') SYMBOL_TABLE[char.charCodeAt(0)] = 1;

/** 估算一段文本的 token 数。代码/JSON 特征（{}[]<>; 等符号密度高）按 ~3 字符/token 估算，
 *  避免固定 4 字符/token 系统性低估；单遍扫描替代两次全局正则匹配，避免分配临时匹配数组。 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let cjk = 0;
  let symbols = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 128) symbols += SYMBOL_TABLE[code] ?? 0;
    else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) cjk += 1;
  }
  const rest = text.length - cjk;
  if (rest <= 0) return cjk;
  return Math.ceil(cjk + rest / (symbols / text.length > 0.1 ? 3 : 4));
}

export interface TokenizerAdapter {
  id: string;
  countText(text: string): number;
  countMessages?: (messages: PrefixMessage[]) => number;
}

type TokenCache = [PrefixMessage['content'], unknown, number];
// 按消息对象缓存 content 与 tool_calls 的估算结果（历史消息反复参与预算统计）；tool_calls 引用变化即失效。
const tokenCache = new WeakMap<PrefixMessage, TokenCache>();
function messageTokens(message: PrefixMessage): number {
  const cached = tokenCache.get(message);
  if (cached && cached[0] === message.content && cached[1] === message.tool_calls) return cached[2];
  const toolCalls = message.tool_calls;
  const toolText = toolCalls === undefined || toolCalls === null ? '' : JSON.stringify(toolCalls);
  const tokens = estimateTokens(message.content ?? '') + estimateTokens(toolText);
  tokenCache.set(message, [message.content, toolCalls, tokens]);
  return tokens;
}

export function countMessageTokens(messages: PrefixMessage[], tokenizer?: TokenizerAdapter): number {
  if (tokenizer?.countMessages) return Math.max(0, Math.floor(tokenizer.countMessages(messages)));
  let sum = 0;
  for (const message of messages) sum += messageTokens(message);
  return sum;
}

/** Deterministic ceiling for the complete request payload. A BPE token consumes at least one UTF-8 byte,
 *  so byte length plus explicit protocol framing is a conservative bound without a native count. */
export function deterministicInputTokenUpperBound(
  messages: readonly unknown[],
  tools: readonly unknown[] = [],
  responseFormat?: unknown,
): number {
  let bytes = 0;
  for (const value of [...messages, ...tools, ...(responseFormat === undefined ? [] : [responseFormat])]) {
    try {
      bytes += Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
    } catch {
      return Number.MAX_SAFE_INTEGER;
    }
  }
  const bound = bytes + messages.length * 64 + tools.length * 64 + (responseFormat === undefined ? 0 : 64);
  return Number.isSafeInteger(bound) && bound >= 0 ? bound : Number.MAX_SAFE_INTEGER;
}

export interface TokenBudgetAllocation {
  total: number;
  system: number;
  task: number;
  history: number;
  tools: number;
  memory: number;
  output: number;
}

/** 将上下文总预算拆成可审计的固定分项；百分比只定义保留区，剩余额度归历史，分项之和始终等于 total。 */
export function allocateTokenBudget(
  total: number,
  reserves: Partial<Pick<TokenBudgetAllocation, 'system' | 'task' | 'tools' | 'memory' | 'output'>> = {},
): TokenBudgetAllocation {
  const normalized = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  let remaining = normalized;
  const reserve = (key: keyof typeof reserves, ratio: number): number => {
    const explicit = reserves[key];
    // 显式值也可能非有限（配置解析、上游计算）：退回比例默认，避免污染分项之和契约。
    const raw = explicit === undefined || !Number.isFinite(explicit) ? Math.floor(normalized * ratio) : Math.floor(explicit);
    const allocated = Math.min(remaining, Math.max(0, raw));
    remaining -= allocated;
    return allocated;
  };
  const system = reserve('system', 0.08);
  const task = reserve('task', 0.08);
  const tools = reserve('tools', 0.12);
  const memory = reserve('memory', 0.05);
  const output = reserve('output', 0.15);
  return { total: normalized, system, task, history: remaining, tools, memory, output };
}

/** 前缀比较用的消息形状（role/content 之外，tool_calls 与 tool_call_id 也参与相等判断） */
interface PrefixMessage {
  role?: string;
  content?: string | null;
  tool_calls?: unknown;
  tool_call_id?: string;
}

/** 估算两组消息的公共前缀 token 数；role/content/tool_calls/tool_call_id 任一不同即断裂。 */
export function sharedPrefixTokens(a: PrefixMessage[], b: PrefixMessage[]): number {
  let tokens = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ma = a[i];
    const mb = b[i];
    if (ma.role !== mb.role || ma.content !== mb.content) break;
    if (ma.tool_calls !== mb.tool_calls && JSON.stringify(ma.tool_calls) !== JSON.stringify(mb.tool_calls)) break;
    if ((ma.tool_call_id ?? '') !== (mb.tool_call_id ?? '')) break;
    tokens += messageTokens(ma);
  }
  return tokens;
}
