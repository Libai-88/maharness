/**
 * tool-discovery-manager.ts —— 工具目录共享模型与 manage_tools 实现。
 * 与 tool-discovery.ts 的目录构建/刷新解耦，避免单文件与单函数超复杂度基线。
 */
import type { CapabilityDescriptor, ToolDef } from './types';
import { estimateTokens } from './tokens';
import { usageOf } from './tool-usage';

export const REQUIRED_TOOLS = new Set(['recall_tool_result']);
/** 保留名：插件不得注册。旧的三件目录工具已并入 manage_tools，名字仍保留在保留集里，避免旧插件或旧会话用同名工具覆盖目录语义。 */
export const CATALOG_MANAGER_TOOLS = new Set(
  'manage_tools discover_tools enable_tools release_tools discover_capabilities enable_capabilities'.split(' '),
);

export interface CapabilityEntry {
  key: string;
  owner: string;
  descriptor: CapabilityDescriptor;
}

export interface CatalogRuntime {
  authorized: ToolDef[];
  byName: Map<string, ToolDef>;
  capabilities: CapabilityEntry[];
}

/**
 * 工具目录状态与「模型可见 payload」解耦：
 * - active 数组（WeakMap key）只承载 schema 稳定面：默认面 + manage_tools + 静态工具，会话内冻结；
 * - enabled/released 才是运行时可调用集合：enable/release 只改它，不改 tools payload。
 */
export interface CatalogState {
  enabled: Set<string>;
  released: Set<string>;
  selectedCapabilities: Set<string>;
  conflicts: { capabilityId: string; shadowedBy: string }[];
  runtime: CatalogRuntime;
  /** 小目录直通模式（payload 含全部授权工具、无 manage_tools）：刷新时允许随授权集合同步更新 payload。 */
  small: boolean;
}

export const schemaTokens = (tool: ToolDef) =>
  estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }));
export const isOnDemand = (tool: ToolDef) => tool.discovery?.onDemand === true;
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 校验并排序授权工具表（重名冲突/重复定义保护保持旧语义）。 */
export function normalizeAuthorized(authorized: ToolDef[]): { list: ToolDef[]; byName: Map<string, ToolDef> } {
  const byName = new Map<string, ToolDef>();
  for (const tool of authorized) {
    if (CATALOG_MANAGER_TOOLS.has(tool.name)) throw new Error('TOOL_DEFINITION_CONFLICT: ' + tool.name);
    const previous = byName.get(tool.name);
    if (
      previous &&
      (previous.handler !== tool.handler ||
        previous.assessApproval !== tool.assessApproval ||
        JSON.stringify({ ...previous, handler: undefined }) !== JSON.stringify({ ...tool, handler: undefined }))
    )
      throw new Error('TOOL_DEFINITION_CONFLICT: ' + tool.name);
    byName.set(tool.name, tool);
  }
  const list = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { list, byName };
}

/** 构建能力索引：共享同一 descriptor 对象的工具视为同一 owner 的多个面，不算冲突。 */
export function indexCapabilities(authorized: ToolDef[]): {
  entries: CapabilityEntry[];
  conflicts: { capabilityId: string; shadowedBy: string }[];
} {
  const all: CapabilityEntry[] = [];
  const descriptorOwners = new WeakMap<object, string>();
  for (const tool of authorized) {
    for (const descriptor of tool.discovery?.capabilities ?? []) {
      const owner = tool.discovery?.pluginId ?? descriptorOwners.get(descriptor) ?? tool.name;
      if (!descriptorOwners.has(descriptor)) descriptorOwners.set(descriptor, owner);
      all.push({ key: descriptor.id, owner, descriptor });
    }
  }
  const byKey = new Map<string, CapabilityEntry>();
  const conflicts: { capabilityId: string; shadowedBy: string }[] = [];
  for (const item of all.sort((a, b) => a.key.localeCompare(b.key) || a.owner.localeCompare(b.owner))) {
    const current = byKey.get(item.key);
    if (!current) byKey.set(item.key, item);
    else if (
      current.owner !== item.owner &&
      !conflicts.some((conflict) => conflict.capabilityId === item.key && conflict.shadowedBy === current.owner)
    )
      conflicts.push({ capabilityId: item.key, shadowedBy: current.owner });
  }
  return { entries: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)), conflicts };
}

type ManagerArgs = {
  action?: 'search' | 'enable' | 'release' | 'call';
  query?: string;
  names?: string[];
  name?: string;
  arguments?: unknown;
  offset?: number;
  limit?: number;
  details?: boolean;
};

const normalizeSearchText = (text: string) => text.toLowerCase().replace(/[\s_\-，、,。:：;；/]+/g, '');
const looseName = (name: string) => name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
const pickLoose = <T>(list: T[], raw: string, names: (item: T) => string[]): T | undefined => {
  const target = looseName(raw);
  const hits = target ? list.filter((item) => names(item).some((name) => looseName(name) === target)) : [];
  return list.find((item) => names(item).includes(raw)) ?? (hits.length === 1 ? hits[0] : undefined);
};
const findTool = (runtime: CatalogRuntime, raw: string) =>
  runtime.byName.get(raw) ?? pickLoose(runtime.authorized, raw, (tool) => [tool.name]);
const findCapability = (runtime: CatalogRuntime, raw: string) =>
  runtime.capabilities.find((item) => item.key === raw) ??
  pickLoose(runtime.capabilities, raw, (item) => [item.key, item.descriptor.name, ...(item.descriptor.aliases ?? [])]);

function scoreTool(tool: ToolDef, query: string, words: string[], normalized: (text: string) => string): number {
  const extra = [tool.description, ...(tool.discovery?.keywords ?? []), tool.discovery?.pluginId ?? ''].join(' ').toLowerCase();
  const exact = tool.name.toLowerCase() === query ? 100 : 0;
  const includes = query && normalized(tool.name).includes(normalized(query)) ? 10 : 0;
  return (
    exact + includes + words.reduce((sum, word) => sum + (tool.name.toLowerCase().includes(word) ? 3 : extra.includes(word) ? 1 : 0), 0)
  );
}

function searchToolMatches(runtime: CatalogRuntime, query: string, words: string[], normalized: (text: string) => string) {
  return runtime.authorized
    .map((tool) => ({ tool, score: scoreTool(tool, query, words, normalized) }))
    .filter((entry) => !words.length || entry.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
}

function toolEntries(matches: { tool: ToolDef; score: number }[], state: CatalogState, args: ManagerArgs, offset: number, limit: number) {
  return matches.slice(offset, offset + limit).map(({ tool }) => ({
    name: tool.name,
    version: tool.version,
    description: tool.description,
    usage: usageOf(tool),
    ...(tool.discovery ? { discovery: tool.discovery } : {}),
    ...(args.details ? { parameters: tool.parameters, outputSchema: tool.outputSchema, permissions: tool.permissions } : {}),
    sideEffect: tool.sideEffect,
    enabled: state.enabled.has(tool.name) && !state.released.has(tool.name),
  }));
}

function scoreCapability(item: CapabilityEntry, query: string, words: string[]): number {
  const fields = [
    item.descriptor.aliases ?? [],
    item.descriptor.inputs ?? [],
    item.descriptor.outputs ?? [],
    item.descriptor.examples ?? [],
  ].flat();
  const haystack = [item.key, item.descriptor.name, item.descriptor.description, ...fields].join(' ').toLowerCase();
  const compact = normalizeSearchText(query);
  const names = [item.descriptor.name, ...(item.descriptor.aliases ?? [])].map(normalizeSearchText).filter((value) => value.length >= 2);
  const aliasScore = names.some((name) => compact.includes(name)) ? 3 : 0;
  return aliasScore + words.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0);
}

function capabilityEntries(runtime: CatalogRuntime, query: string, words: string[], limit: number) {
  return runtime.capabilities
    .map((item) => ({ item, score: scoreCapability(item, query, words) }))
    .filter((entry) => !words.length || entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.key.localeCompare(b.item.key))
    .slice(0, limit)
    .map(({ item }) => ({
      id: item.key,
      name: item.descriptor.name,
      description: item.descriptor.description,
      tools: item.descriptor.tools.filter((name) => runtime.byName.has(name)),
    }));
}

function managerSearch(runtime: CatalogRuntime, state: CatalogState, args: ManagerArgs) {
  const query = String(args.query ?? '')
    .toLowerCase()
    .trim();
  const base = query.split(/[\s，、,;；]+/).filter(Boolean);
  const extra = base.flatMap((w) => (/\p{Script=Han}/u.test(w) ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)) : []));
  const words = [...new Set([...base, ...extra])];
  const normalized = (text: string) => text.toLowerCase().replace(/[_\-\s]/g, '');
  const matches = searchToolMatches(runtime, query, words, normalized);
  const offset = args.offset ?? 0;
  const limit = Math.min(20, Math.max(1, args.limit ?? 10));
  return {
    ok: true,
    data: {
      total: matches.length,
      nextOffset: offset + limit < matches.length ? offset + limit : null,
      tools: toolEntries(matches, state, args, offset, limit),
      // 能力索引随工具索引一起返回：模型不必再多记一个 discover_capabilities。
      capabilities: capabilityEntries(runtime, query, words, limit),
    },
  };
}

function managerEnable(runtime: CatalogRuntime, state: CatalogState, args: ManagerArgs) {
  const requested = [...new Set((args.names ?? []).map((name) => String(name).trim()).filter(Boolean))];
  if (!requested.length) return { ok: false, error: 'names 不能为空' };
  const resolved = requested.map((raw) => ({ tool: findTool(runtime, raw), capability: findCapability(runtime, raw) }));
  const unknown = requested.filter((_, index) => !resolved[index].tool && !resolved[index].capability);
  if (unknown.length)
    return {
      ok: false,
      error: `包含不存在或未授权的工具或能力: ${unknown.join('、')}`,
      failure: { code: 'TOOL_NOT_AUTHORIZED', retryable: false, outcome: 'not_started' as const },
    };
  const direct = resolved.flatMap((x) => (x.tool ? [x.tool.name] : []));
  const fromCaps = resolved.flatMap((x) => x.capability?.descriptor.tools ?? []).filter((n) => runtime.byName.has(n));
  const tools = [...new Set([...direct, ...fromCaps])];
  const capabilities = [...new Set(resolved.flatMap((x) => (x.capability ? [x.capability] : [])))];
  for (const name of tools) {
    state.released.delete(name);
    state.enabled.add(name);
  }
  for (const item of capabilities) state.selectedCapabilities.add(item.key);
  return {
    ok: true,
    data: {
      enabled: tools,
      capabilities: capabilities.map((item) => item.key),
      note: '已启用（不改变工具面）；使用 manage_tools({action:"call",name,arguments}) 调用；参数契约可 search details:true 查看',
    },
  };
}

function managerRelease(runtime: CatalogRuntime, state: CatalogState, args: ManagerArgs) {
  const rawNames = (args.names ?? []).map((raw) => findTool(runtime, String(raw).trim())?.name);
  const names = [...new Set(rawNames.filter((n): n is string => !!n && !REQUIRED_TOOLS.has(n)))];
  for (const name of names) {
    state.enabled.delete(name);
    state.released.add(name);
  }
  for (const id of [...state.selectedCapabilities]) {
    const capability = runtime.capabilities.find((item) => item.key === id);
    if (!capability || !capability.descriptor.tools.some((name) => state.enabled.has(name))) state.selectedCapabilities.delete(id);
  }
  return { ok: true, data: { released: names } };
}

/** call 动作只做形状/状态校验；真正的工具执行由 preflight 层解包为目标工具的原生调用。 */
function managerCall(runtime: CatalogRuntime, state: CatalogState, args: ManagerArgs) {
  const rawTarget = typeof args.name === 'string' ? args.name.trim() : '';
  if (!rawTarget) return { ok: false, error: 'call 需要非空 name（目标工具名）' };
  if (!isPlainObject(args.arguments)) return { ok: false, error: 'call 的 arguments 必须是对象' };
  const target = findTool(runtime, rawTarget);
  if (!target)
    return {
      ok: false,
      error: `工具「${rawTarget}」不存在或未授权`,
      failure: { code: 'TOOL_NOT_AUTHORIZED', retryable: false, outcome: 'not_started' as const },
    };
  if (!state.enabled.has(target.name) || state.released.has(target.name))
    return {
      ok: false,
      error: `工具「${target.name}」未启用或已释放：请先 manage_tools({action:"enable",names:["${target.name}"]}) 再 call`,
      failure: { code: 'TOOL_NOT_ENABLED', retryable: false, outcome: 'not_started' as const },
    };
  return {
    ok: false,
    error: 'manage_tools.call 需经工具执行链路解包执行；请直接发起目标工具调用',
    failure: { code: 'TOOL_CALL_REQUIRES_PREFLIGHT', retryable: false, outcome: 'not_started' as const },
  };
}

export function createManagerTool(runtime: CatalogRuntime, state: CatalogState): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    name: 'manage_tools',
    description:
      '管理本任务可见的工具：search 查找已授权工具与能力；enable 标记可用（不改变工具面）；call 调用已启用工具（arguments 为该工具参数对象）；release 取消可用。不能扩大权限。',
    sideEffect: 'none',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'enable', 'release', 'call'], description: '要执行的管理动作' },
        query: { type: 'string', description: 'search 关键词；省略返回索引' },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'enable/release 的工具名；enable 也可写能力 id',
        },
        name: { type: 'string', description: 'call 的目标工具名' },
        arguments: { type: 'object', description: 'call 的目标工具参数对象' },
        offset: { type: 'integer', minimum: 0, description: 'search 分页起点' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'search 返回条数' },
        details: { type: 'boolean', description: 'search 时返回完整参数契约' },
      },
      required: ['action'],
    },
    outputSchema: { type: 'object', properties: { tools: { type: 'array' }, enabled: { type: 'array' } } },
    async handler(args: ManagerArgs) {
      if (args.action === 'search') return managerSearch(runtime, state, args);
      if (args.action === 'enable') return managerEnable(runtime, state, args);
      if (args.action === 'release') return managerRelease(runtime, state, args);
      if (args.action === 'call') return managerCall(runtime, state, args);
      return { ok: false, error: 'action 必须是 search / enable / release / call' };
    },
  };
}
