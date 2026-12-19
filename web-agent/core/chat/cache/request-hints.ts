/**
 * core/chat/cache/request-hints.ts —— 请求侧缓存提示的 400 自动降级（纯函数 + 进程内记忆）。
 * 真实世界里的中转网关/旧版本模型经常不认识新字段：遇到 400 先剥掉被拒的缓存提示重试一次，
 * 并记住该 provider/model 以后不再发同一字段，避免每次请求都撞一次 400。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ChatCachePlan } from '../../../kernel/plugin-api';

interface DisabledEntry {
  hints: Set<string>;
  expiresAt: number;
}

interface PersistedHintFile {
  version?: number;
  routes?: Record<string, { expiresAt?: number; hints?: unknown }>;
}

export interface DisabledHintRoute {
  routeKey: string;
  providerId: string;
  model: string;
  hints: string[];
  expiresAt: number;
  expiresInMs: number;
}

const disabledByRoute = new Map<string, DisabledEntry>();
export const HINT_DISABLE_TTL_MS = 24 * 3600_000;
const MAX_DISABLED_ROUTES = 200;
let hintStorePath: string | undefined;
let hydrated = false;

function routeKey(providerId: string, model: string): string {
  return `${providerId}|${model}`;
}

function hydrate(now: number): void {
  if (!hintStorePath || hydrated) return;
  hydrated = true;
  try {
    const parsed = JSON.parse(readFileSync(hintStorePath, 'utf8')) as PersistedHintFile;
    if (parsed.version !== 1 || !parsed.routes || typeof parsed.routes !== 'object') return;
    for (const [key, value] of Object.entries(parsed.routes).slice(-MAX_DISABLED_ROUTES)) {
      const expiresAt = value?.expiresAt;
      const hints = Array.isArray(value?.hints) ? value.hints.filter((hint): hint is string => typeof hint === 'string') : [];
      if (typeof expiresAt !== 'number' || expiresAt <= now || hints.length === 0) continue;
      disabledByRoute.set(key, { hints: new Set(hints), expiresAt });
    }
  } catch {
    /* 文件不存在或损坏：当作没有历史降级记忆 */
  }
}

function persist(): void {
  if (!hintStorePath) return;
  try {
    mkdirSync(dirname(hintStorePath), { recursive: true });
    const routes: Record<string, { expiresAt: number; hints: string[] }> = {};
    for (const [key, entry] of disabledByRoute) routes[key] = { expiresAt: entry.expiresAt, hints: [...entry.hints] };
    const temp = `${hintStorePath}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, routes }), 'utf8');
    renameSync(temp, hintStorePath);
  } catch {
    /* 持久化失败不能影响请求主链路，内存记忆仍生效 */
  }
}

/** 由对话插件在启动时指定跨重启降级记忆文件；传空恢复进程内模式。 */
export function configureHintStore(path?: string): void {
  disabledByRoute.clear();
  hintStorePath = path;
  hydrated = false;
}

function routeEntry(key: string, now: number): DisabledEntry | undefined {
  const entry = disabledByRoute.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt > now) return entry;
  disabledByRoute.delete(key);
  return undefined;
}

/** 读取尚未过期的降级记忆（默认 24h，过期自动遗忘；配置 store 后跨重启保留）。 */
export function disabledHintsFor(providerId: string, model: string, now = Date.now()): string[] {
  hydrate(now);
  return [...(routeEntry(routeKey(providerId, model), now)?.hints ?? [])];
}

export function rememberDisabledHint(providerId: string, model: string, hint: string, now = Date.now()): void {
  hydrate(now);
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
  persist();
}

/** 当前未过期的降级记忆清单（诊断/设置页观测用；不触发写盘）。 */
export function listDisabledHints(now = Date.now()): DisabledHintRoute[] {
  hydrate(now);
  const routes: DisabledHintRoute[] = [];
  for (const [key, entry] of [...disabledByRoute]) {
    if (entry.expiresAt <= now) {
      disabledByRoute.delete(key);
      continue;
    }
    const split = key.indexOf('|');
    const providerId = split >= 0 ? key.slice(0, split) : key;
    const model = split >= 0 ? key.slice(split + 1) : '';
    routes.push({
      routeKey: key,
      providerId,
      model,
      hints: [...entry.hints],
      expiresAt: entry.expiresAt,
      expiresInMs: entry.expiresAt - now,
    });
  }
  return routes.sort((a, b) => a.expiresAt - b.expiresAt || a.routeKey.localeCompare(b.routeKey));
}

export function clearDisabledHints(providerId?: string, model?: string): void {
  hydrate(Date.now());
  if (providerId === undefined) {
    disabledByRoute.clear();
    persist();
    return;
  }
  if (model === undefined) {
    for (const key of [...disabledByRoute.keys()]) {
      if (key.startsWith(`${providerId}|`)) disabledByRoute.delete(key);
    }
    persist();
    return;
  }
  disabledByRoute.delete(routeKey(providerId, model));
  persist();
}

function cacheErrorRelevant(errorText: string): boolean {
  return /prompt_cache|cache_control|cache_creation|cache_read|cache_write|cache_retention|cache_options|cached_content|cachedcontent|cachedcontents|unknown field|unknown name|unrecognized request argument|extra inputs are not permitted/i.test(
    errorText,
  );
}

const PROMPT_CACHE_KEY_RE = /prompt_cache_key/i;
const PROMPT_CACHE_RETENTION_RE = /prompt_cache_retention|retention/i;
const PROMPT_CACHE_OPTIONS_RE = /prompt_cache_options|prompt_cache_ttl|prompt_cache_breakpoint/i;
const NAMED_CACHE_FIELD_RE =
  /prompt_cache_(?:key|retention|options|ttl|breakpoint)|cache_control|cached_content|cachedcontent|cachedcontents/i;

function stripExplicitResource(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.explicitResource) return false;
  const explicitRejected = /prompt_cache_options|cache_control|cached_content|cachedcontent|cachedcontents|explicit/i.test(errorText);
  if (!explicitRejected && !generic) return false;
  next.explicitResource = false;
  delete next.explicitResourceId;
  hidden.push('explicitResource');
  return true;
}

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

function stripGpt56Explicit(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.gpt56Options || !next.gpt56Explicit) return false;
  const explicitRejected = /prompt_cache_options[^\n]*(?:mode|explicit)|(?:mode|explicit)[^\n]*prompt_cache_options/i.test(errorText);
  const mentionsMode = /\bexplicit\b|\bmode\b/i.test(errorText) && /prompt_cache|cache_options/i.test(errorText);
  if (!explicitRejected && !mentionsMode && !generic) return false;
  next.gpt56Explicit = false;
  hidden.push('gpt56Explicit');
  return true;
}

function stripGpt56Options(next: ChatCachePlan, hidden: string[], errorText: string, generic: boolean): boolean {
  if (!next.gpt56Options || !(PROMPT_CACHE_OPTIONS_RE.test(errorText) || generic)) return false;
  next.gpt56Options = false;
  next.gpt56Explicit = false;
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
  const steps = [stripExplicitResource, stripPromptKey, stripRetention, stripGpt56Explicit, stripGpt56Options];
  let changed = false;
  for (const step of steps) {
    if (!step(next, hidden, errorText, generic)) continue;
    changed = true;
    // 点名具体字段时只剥最靠前的一层（例如 explicit → 隐式 options → 关闭 options）；泛化报错一次剥干净。
    if (!generic) return next;
  }
  return changed ? next : null;
}

/** Anthropic 原生路径：顶层 cache_control 被拒 → 显式断点回退 → 再被拒则关闭缓存提示。 */
/** 显式资源请求被网关 400 拒绝：关闭显式提示并交由自动缓存重试；其余错误不误伤。 */
function stripExplicitOnAnthropic(plan: ChatCachePlan, errorText: string): ChatCachePlan | null {
  if (!plan.explicitResource) return null;
  if (!/cache_control|caching|prompt_cache|cache/i.test(errorText)) return null;
  return {
    ...plan,
    explicitResource: false,
    explicitResourceId: undefined,
    disabledHints: [...(plan.disabledHints ?? []), 'explicitResource'],
  };
}

export function degradeAnthropicHints(plan: ChatCachePlan | undefined, errorText: string): ChatCachePlan | null {
  if (!plan) return null;
  if (
    !/cache_control|cache_creation|cache_read|cache_write|caching|extra inputs are not permitted|unrecognized request argument|unknown field/i.test(
      errorText,
    )
  ) {
    return null;
  }
  const explicit = stripExplicitOnAnthropic(plan, errorText);
  if (explicit) return explicit;
  if (plan.anthropicMode === 'none') return null;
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

/** Gemini 原生路径：cachedContent/缓存参数被 400 拒绝后关闭显式资源，回落自动缓存。 */
export function degradeGeminiHints(plan: ChatCachePlan | undefined, errorText: string): ChatCachePlan | null {
  if (!plan || plan.disabledHints?.includes('all') || !plan.explicitResource) return null;
  if (!/cached_content|cachedcontent|cachedcontents|unknown name|unknown field|invalid argument|invalid_argument|cache/i.test(errorText)) {
    return null;
  }
  return {
    ...plan,
    explicitResource: false,
    explicitResourceId: undefined,
    disabledHints: [...(plan.disabledHints ?? []), 'explicitResource'],
  };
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
      next.gpt56Explicit = false;
      next.anthropicMode = 'none';
    }
    if (hint === 'gpt56Explicit') next.gpt56Explicit = false;
    if (hint === 'explicitResource') {
      next.explicitResource = false;
      delete next.explicitResourceId;
    }
    if (hint === 'anthropicTopLevel' && next.anthropicMode === 'top-level') next.anthropicMode = 'explicit';
    if (hint === 'anthropicExplicit' && next.anthropicMode !== 'none') next.anthropicMode = 'none';
  }
  return next;
}
