/**
 * core/present/sources.ts —— 把 sources 里的 tool_call_id 回读成视图 state。
 *
 * 模型不重抄工具数据：只给 key → id（或 name 取当前 run 最近一次成功结果），
 * 这里把该结果的 data 放进 state[key]，data 里的 `$state` 再指向它。
 */
import type { ViewValue } from '../../contracts/ui';
import type { ToolContext } from '../../kernel/plugin-api';

export type SourceRef = string | { id?: string; name?: string };
export type SourcesArg = Record<string, SourceRef>;

export interface ResolvedSources {
  state: Record<string, ViewValue>;
  firstId?: string;
  firstKey?: string;
  count: number;
}

export type ResolveResult = { ok: true; value: ResolvedSources } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sourceOf(raw: SourceRef): { id?: string; name?: string } {
  if (typeof raw === 'string') return raw.trim() ? { id: raw.trim() } : {};
  if (!isRecord(raw)) return {};
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined,
  };
}

/** 只允许安全的 state 根键；同时也是 `$state` 路径第一段。 */
export function sourceKeyOf(key: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(key);
}

function readSource(
  ctx: ToolContext,
  key: string,
  raw: SourceRef,
): { ok: true; data: ViewValue; id: string } | { ok: false; error: string } {
  const { id, name } = sourceOf(raw);
  const page = id ? ctx.results?.read(id, 0, 16000) : name ? ctx.results?.latest?.(name) : undefined;
  if (!page) {
    return {
      ok: false,
      error: `找不到工具结果: ${key}${id ? ` (id=${id})` : name ? ` (name=${name})` : '（缺少 id/name）'}`,
    };
  }
  if (page.truncated) return { ok: false, error: `工具结果太大，无法安全放进视图: ${key}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(page.content);
  } catch {
    return { ok: false, error: `工具结果不是 JSON: ${key}` };
  }
  const data = isRecord(parsed) && Object.hasOwn(parsed, 'data') ? parsed.data : parsed;
  if (!isRecord(data) && !Array.isArray(data)) return { ok: false, error: `工具结果没有可展示的 data: ${key}` };
  return { ok: true, data: data as ViewValue, id: page.id };
}

export function resolveSources(ctx: ToolContext, sources: SourcesArg | undefined): ResolveResult {
  const entries = Object.entries(sources ?? {});
  if (entries.length > 8) return { ok: false, error: 'sources 最多 8 个 key' };
  const state: Record<string, ViewValue> = {};
  let firstId: string | undefined;
  let firstKey: string | undefined;

  for (const [key, raw] of entries) {
    if (!sourceKeyOf(key)) return { ok: false, error: `source key 不合法: ${key}（需字母开头，仅字母/数字/_/-）` };
    if (Object.hasOwn(state, key)) return { ok: false, error: `source key 重复: ${key}` };
    const source = readSource(ctx, key, raw);
    if (!source.ok) return source;
    const { data, id } = source;
    state[key] = data;
    firstId ??= id;
    firstKey ??= key;
  }

  return { ok: true, value: { state, firstId, firstKey, count: entries.length } };
}
