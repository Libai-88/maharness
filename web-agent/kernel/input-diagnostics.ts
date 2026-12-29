import { createHash } from 'node:crypto';
import { countMessageTokens, estimateTokens, type TokenizerAdapter } from './tokens';
import type { LLMMessage } from './types';

export interface InputDiagnostics {
  capabilityRevision?: number;
  toolSources?: { name: string; tokens: number }[];
  measurement?: 'estimated' | 'tokenizer';
  messageTokens: number;
  toolTokens: number;
  sources: { source: string; tokens: number }[];
  fingerprint: string;
  attemptId?: string;
  resumedFromTurn?: number;
}

const msgCache = new WeakMap<LLMMessage, { c: string | null | undefined; tc: LLMMessage['tool_calls']; n: number }>();
const jsonTokensCache = new WeakMap<object, number>();

function estimateJsonTokens(value: unknown): number {
  if (!value || typeof value !== 'object') return estimateTokens(JSON.stringify(value));
  const cached = jsonTokensCache.get(value);
  if (cached !== undefined) return cached;
  const tokens = estimateTokens(JSON.stringify(value));
  jsonTokensCache.set(value, tokens);
  return tokens;
}

export function describeModelInput(messages: LLMMessage[], tools: unknown[], tokenizer?: TokenizerAdapter): InputDiagnostics {
  const rawSources = new Map<string, number>();
  let rawTotal = 0;
  for (const message of messages) {
    let hit = msgCache.get(message);
    if (!hit || hit.c !== message.content || hit.tc !== message.tool_calls) {
      const n =
        estimateTokens(message.content ?? '') + (message.tool_calls != null ? estimateTokens(JSON.stringify(message.tool_calls)) : 0);
      hit = { c: message.content, tc: message.tool_calls, n };
      msgCache.set(message, hit);
    }
    rawTotal += hit.n;
    const source = message.context?.source ?? (message.role === 'tool' ? 'tool-observation' : 'history');
    rawSources.set(source, (rawSources.get(source) ?? 0) + hit.n);
  }
  const messageTokens = tokenizer?.countMessages ? countMessageTokens(messages, tokenizer) : rawTotal;
  // 累计目标值四舍五入后差分（伸缩相消），原生只计数一次也能严格保证 sources 之和 === messageTokens。
  const weights: [string, number][] = rawTotal > 0 ? [...rawSources] : [['history', 1]];
  let before = 0;
  let after = 0;
  const sources = weights.map(([source, value]) => {
    after += value;
    const target = Math.round((after / (rawTotal || 1)) * messageTokens);
    const tokens = target - before;
    before = target;
    return { source, tokens };
  });
  const toolSources = tools.map((tool) => ({
    name: String((tool as { name?: string }).name ?? ''),
    tokens: estimateJsonTokens(tool),
  }));
  return {
    measurement: tokenizer ? 'tokenizer' : 'estimated',
    toolSources,
    messageTokens,
    toolTokens: estimateJsonTokens(tools),
    sources: rawTotal > 0 || sources[0]?.tokens > 0 ? sources : [],
    fingerprint: createHash('sha256').update(JSON.stringify({ messages, tools })).digest('hex'),
  };
}
