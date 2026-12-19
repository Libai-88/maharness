/**
 * core/chat/cache/request-hints.ts —— 请求侧缓存提示的 400 自动降级（纯函数 + 进程内记忆）。
 * 真实世界里的中转网关/旧版本模型经常不认识新字段：遇到 400 先剥掉被拒的缓存提示重试一次，
 * 并记住该 provider/model 以后不再发同一字段，避免每次请求都撞一次 400。
 */
import type { ChatCachePlan } from '../../../kernel/plugin-api';

interface DisabledEntry {
  hints: Set<string>;
  expiresAt: number;
}

const disabledByRoute = new Map<string, DisabledEntry>();
export const HINT_DISABLE_TTL_MS = 24 * 3600_000;
const MAX_DISABLED_ROUTES = 200;

function routeKey(providerId: string, model: string): string {
  return `${providerId}|${model}`;
}

function routeEntry(key: string, now: number): DisabledEntry | undefined {
  const entry = disabledByRoute.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt > now) return entry;
  disabledByRoute.delete(key);
  return undefined;
}

/** 读取尚未过期的降级记忆（默认 24h，过期自动遗忘；跨重启仍不保留）。 */
export function disabledHintsFor(providerId: string, model: string, now = Date.now()): string[] {
  return [...(routeEntry(routeKey(providerId, model), now)?.hints ?? [])];
}

export function rememberDisabledHint(providerId: string, model: string, hint: string, now = Date.now()): void {
  const key = routeKey(providerId, model);
  const prev = routeEntry(key, now);
  const hints = prev?.hints ?? new Set<string>();
  hints.add(hint);
  disabledByRoute.delete(key);
  disabledByRoute.set(key, { hints, expiresAt: now + HINT_DISABLE_TTL_MS });
  while (disabledByRoute.size > MAX_DISABLED_ROUTES) {
    const oldest = disabledByRoute.keys().next().value;
    if (oldest === undefined) break;
    disabledByRoute.delete(oldest);
  }
}

export function clearDisabledHints(providerId?: string, model?: string): void {
  if (providerId === undefined) {
    disabledByRoute.clear();
    return;
  }
  if (model === undefined) {
    for (const key of [...disabledByRoute.keys()]) {
      if (key.startsWith(`${providerId}|`)) disabledByRoute.delete(key);
    }
    return;
  }
  disabledByRoute.delete(routeKey(providerId, model));
}

function cacheErrorRelevant(errorText: string): boolean {
  return /prompt_cache|cache_control|cache_creation|cache_read|cache_write|cache_retention|cache_options|unknown field|unrecognized request argument|extra inputs are not permitted/i.test(
    errorText,
  );
}

const PROMPT_CACHE_KEY_RE = /prompt_cache_key/i;
const PROMPT_CACHE_RETENTION_RE = /prompt_cache_retention|retention/i;
const PROMPT_CACHE_OPTIONS_RE = /prompt_cache_options|prompt_cache_ttl|prompt_cache_breakpoint/i;
const NAMED_CACHE_FIELD_RE = /prompt_cache_(?:key|retention|options|ttl|breakpoint)/i;

function stripPromptKey(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.promptCacheKey || !(PROMPT_CACHE_KEY_RE.test(errorText) || generic)) return false;
  next.promptCacheKey = false;
  hidden.push('promptCacheKey');
  return true;
}

function stripRetention(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.retention || !(PROMPT_CACHE_RETENTION_RE.test(errorText) || generic)) return false;
  delete next.retention;
  hidden.push('retention');
  return true;
}

function stripGpt56Options(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.gpt56Options || !(PROMPT_CACHE_OPTIONS_RE.test(errorText) || generic)) return false;
  next.gpt56Options = false;
  next.anthropicMode = 'none';
  hidden.push('gpt56Options');
  return true;
}

/**
 * OpenAI 兼容路径：只剥掉被 400 点名的字段；若错误泛泛提到缓存参数但无具体字段名，则全部剥掉。
 * 返回 null 表示无提示可降级。
 */
export function degradeOpenAIHints(plan: ChatCachePlan | undefined, errorText: string): ChatCachePlan | null {
  if (!plan || plan.disabledHints?.includes('all')) return null;
  if (!cacheErrorRelevant(errorText)) return null;
  const hidden = [...(plan.disabledHints ?? [])];
  const next: ChatCachePlan = { ...plan, disabledHints: hidden };
  // 只有泛泛提到 prompt_cache 且未点名具体字段时才全部剥离；点名具体字段时只剥被拒的那一项。
  const generic = /prompt_cache/i.test(errorText) && !NAMED_CACHE_FIELD_RE.test(errorText);
  const changed = [
    stripPromptKey(next, hidden, errorText, generic),
    stripRetention(next, hidden, errorText, generic),
    stripGpt56Options(next, hidden, errorText, generic),
  ].some(Boolean);
  return changed ? next : null;
}

/** Anthropic 原生路径：顶层 cache_control 被拒 → 显式断点回退 → 再被拒则关闭缓存提示。 */
export function degradeAnthropicHints(plan: ChatCachePlan | undefined, errorText: string): ChatCachePlan | null {
  if (!plan || plan.anthropicMode === 'none') return null;
  if (
    !/cache_control|cache_creation|cache_read|cache_write|caching|extra inputs are not permitted|unrecognized request argument|unknown field/i.test(
      errorText,
    )
  ) {
    return null;
  }
  if (plan.anthropicMode === 'top-level') {
    return {
      ...plan,
      anthropicMode: 'explicit',
      disabledHints: [...(plan.disabledHints ?? []), 'anthropicTopLevel'],
    };
  }
  if (plan.anthropicMode === 'explicit') {
    return {
      ...plan,
      anthropicMode: 'none',
      disabledHints: [...(plan.disabledHints ?? []), 'anthropicExplicit'],
    };
  }
  return null;
}

export function applyHintDisables(plan: ChatCachePlan, providerId: string, model: string): ChatCachePlan {
  const disabled = disabledHintsFor(providerId, model);
  if (!disabled.length) return plan;
  const next: ChatCachePlan = { ...plan };
  const hidden = [...(plan.disabledHints ?? [])];
  next.disabledHints = hidden;
  for (const hint of disabled) {
    if (!hidden.includes(hint)) hidden.push(hint);
    if (hint === 'promptCacheKey') next.promptCacheKey = false;
    if (hint === 'retention') delete next.retention;
    if (hint === 'gpt56Options') {
      next.gpt56Options = false;
      next.anthropicMode = 'none';
    }
    if (hint === 'anthropicTopLevel' && next.anthropicMode === 'top-level') next.anthropicMode = 'explicit';
    if (hint === 'anthropicExplicit' && next.anthropicMode !== 'none') next.anthropicMode = 'none';
  }
  return next;
}
