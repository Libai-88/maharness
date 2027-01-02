/**
 * tool-discovery-manager.ts —— 工具目录共享模型与 manage_tools 实现。
 * 与 tool-discovery.ts 的目录构建/刷新解耦，避免单文件与单函数超复杂度基线。
 */
import type { CapabilityDescriptor, ToolDef } from './types';
import { toolSearchWords } from '../contracts/tool-name-match';
import { manageCall, manageEnable, manageRelease } from '../contracts/tool-catalog-manage';
import { estimateTokens } from './tokens';
import { usageOf } from './tool-usage';

export const REQUIRED_TOOLS = new Set(['recall_tool_result']);
/** 保留名：插件不得注册。旧的三件目录工具已并入 manage_tools，名字仍保留在保留集里，避免旧插件或旧会话用同名工具覆盖目录语义。 */
export const CATALOG_MANAGER_TOOLS = new Set([
  'manage_tools',
  'discover_tools',
  'enable_tools',
  'release_tools',
  'discover_capabilities',
  'enable_capabilities',
]);
const MANAGERS = CATALOG_MANAGER_TOOLS;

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

/** 校验并排序授权工具表（重名冲突/重复定义保护保持旧语义）。 */
export function normalizeAuthorized(authorized: ToolDef[]): { list: ToolDef[]; byName: Map<string, ToolDef> } {
  const byName = new Map<string, ToolDef>();
  for (const tool of authorized) {
    if (MANAGERS.has(tool.name)) throw new Error('TOOL_DEFINITION_CONFLICT: ' + tool.name);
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

function scoreTool(tool: ToolDef, query: string, words: string[], normalized: (text: string) => string): number {
  const exact = tool.name.toLowerCase() === query ? 100 : 0;
  const includes = query && normalized(tool.name).includes(normalized(query)) ? 10 : 0;
  const terms = words.reduce(
    (sum, word) =>
      sum +
      (tool.name.toLowerCase().includes(word)
        ? 3
        : [tool.description, ...(tool.discovery?.keywords ?? []), tool.discovery?.pluginId ?? ''].join(' ').toLowerCase().includes(word)
          ? 1
          : 0),
    0,
  );
  return exact + includes + terms;
}

function searchToolMatches(
  runtime: CatalogRuntime,
  query: string,
  words: string[],
  normalized: (text: string) => string,
): { tool: ToolDef; score: number }[] {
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
  const haystack = [
    item.key,
    item.descriptor.name,
    item.descriptor.description,
    ...(item.descriptor.aliases ?? []),
    ...(item.descriptor.inputs ?? []),
    ...(item.descriptor.outputs ?? []),
    ...(item.descriptor.examples ?? []),
  ]
    .join(' ')
    .toLowerCase();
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
  const words = toolSearchWords(query);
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
      if (args.action === 'enable') return manageEnable(runtime, state, args);
      if (args.action === 'release') return manageRelease(runtime, state, args, REQUIRED_TOOLS);
      if (args.action === 'call') return manageCall(runtime, state, args);
      return { ok: false, error: 'action 必须是 search / enable / release / call' };
    },
  };
}
