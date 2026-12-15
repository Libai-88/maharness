import type { CapabilityDescriptor, ToolDef } from './types';
import { estimateTokens } from './tokens';

/**
 * 默认模型面（surface）：一个 shell 原语 + 七个文件原语。
 * 其余能力不进首轮 schema，由 manage_tools 按需加载——
 * 这是「脚手架」定位的结构性约束，不要往这里加专用工具（见 docs/CAPABILITY-BUDGET.md）。
 */
const DEFAULT_TOOLS = new Set(['powershell_execute', 'list_dir', 'read_file', 'glob', 'grep', 'write_file', 'edit_file', 'delete_file']);
/** 对外只读视图：给预算检查脚本与回归测试用，避免它们各自维护一份清单。 */
export const DEFAULT_SURFACE: readonly string[] = [...DEFAULT_TOOLS].sort();
const REQUIRED_TOOLS = new Set(['recall_tool_result']);
const OBSERVATION_TOOLS = new Set(['list_dir', 'glob', 'grep', 'read_file']);
/**
 * 保留名：插件不得注册这些名字。旧的三件目录工具已并入 manage_tools，
 * 名字仍保留在保留集里，避免旧插件或旧会话用同名工具覆盖目录语义。
 */
export const CATALOG_MANAGER_TOOLS = new Set([
  'manage_tools',
  'discover_tools',
  'enable_tools',
  'release_tools',
  'discover_capabilities',
  'enable_capabilities',
]);
const MANAGERS = CATALOG_MANAGER_TOOLS;
interface CatalogState {
  released: Set<string>;
  selectedCapabilities: Set<string>;
  conflicts: { capabilityId: string; shadowedBy: string }[];
}
const states = new WeakMap<ToolDef[], CatalogState>();
export const toolCatalogBudget = (contextWindow: number) => Math.min(4096, Math.max(0, Math.floor(contextWindow * 0.85 * 0.1)));
export const releasedToolNames = (active: ToolDef[]) => [...(states.get(active)?.released ?? [])].sort();
export const selectedCapabilityNames = (active: ToolDef[]) => [...(states.get(active)?.selectedCapabilities ?? [])].sort();
export const capabilityConflicts = (active: ToolDef[]) => [...(states.get(active)?.conflicts ?? [])];
const schemaTokens = (tool: ToolDef) =>
  estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }));
const isOnDemand = (tool: ToolDef) => tool.discovery?.onDemand === true;
/** 首轮/恢复时是否直接激活：onDemand 工具只能经 manage_tools 进入。 */
function initiallyActive(tool: ToolDef, small: boolean, restored: Set<string>, released: Set<string>): boolean {
  if (released.has(tool.name)) return false;
  // onDemand 工具只能经 manage_tools 进入，但一旦显式启用就必须跨轮保留；
  // 否则下一轮 refreshToolCatalog 会把它丢掉，模型只能看到“工具不存在”。
  if (isOnDemand(tool)) return restored.has(tool.name);
  return OBSERVATION_TOOLS.has(tool.name) || small || restored.has(tool.name);
}

/** 首轮/恢复时的公共选择：预算判断与激活集合只在这里定义一次。 */
function selectInitial(
  authorized: ToolDef[],
  tokenBudget: number,
  restored: Set<string>,
  released: Set<string>,
): { small: boolean; active: ToolDef[] } {
  const small = authorized.reduce((sum, tool) => sum + schemaTokens(tool), 0) <= tokenBudget;
  const active = authorized.filter((tool) => REQUIRED_TOOLS.has(tool.name) || initiallyActive(tool, small, restored, released));
  return { small, active };
}

/** 首轮工具名选择纯函数：只算名字与预算，不构造 manager/capability schema。
 *  运行准备阶段用它给 persona 激活提供工具面，完整目录仍由执行循环按需构建一次。 */
export function firstTurnToolNames(authorized: ToolDef[], tokenBudget = 4096): string[] {
  const byName = new Map(authorized.map((tool) => [tool.name, tool]));
  const tools = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const { small, active } = selectInitial(tools, tokenBudget, new Set(), new Set());
  const names = active.map((tool) => tool.name);
  if (!(small && active.length === tools.length)) names.push('manage_tools');
  return names.sort((a, b) => a.localeCompare(b));
}

/** enable() 的候选名已按 byName.has 过滤；查找收成一处，缺名按内部错误处理。 */
function toolNamed(byName: Map<string, ToolDef>, name: string): ToolDef {
  const tool = byName.get(name);
  if (!tool) throw new Error(`TOOL_NOT_FOUND: ${name}`);
  return tool;
}

/** The catalog only contains capabilities already authorized for this run. */
export function createToolCatalog(
  authorized: ToolDef[],
  restoredEnabled: string[] = [],
  tokenBudget = 4096,
  restoredReleased: string[] = [],
): ToolDef[] {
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
  authorized = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const restored = new Set(restoredEnabled);
  const released = new Set(restoredReleased.filter((name) => !REQUIRED_TOOLS.has(name) && !MANAGERS.has(name)));
  const { small, active } = selectInitial(authorized, tokenBudget, restored, released);
  const state: CatalogState = { released, selectedCapabilities: new Set(), conflicts: [] };
  states.set(active, state);
  if (small && active.length === authorized.length) return active;
  // Reserve space for the manager schema; required/restored tools are never silently dropped.
  const capabilityIndex = (() => {
    const all: { key: string; owner: string; descriptor: CapabilityDescriptor }[] = [];
    const descriptorOwners = new WeakMap<object, string>();
    for (const tool of authorized) {
      for (const descriptor of tool.discovery?.capabilities ?? []) {
        // Tools that share one descriptor object are facets of the same capability,
        // not competing owners. Explicit plugin ids remain the strongest owner key.
        const owner = tool.discovery?.pluginId ?? descriptorOwners.get(descriptor) ?? tool.name;
        if (!descriptorOwners.has(descriptor)) descriptorOwners.set(descriptor, owner);
        all.push({ key: descriptor.id, owner, descriptor });
      }
    }
    const byKey = new Map<string, { key: string; owner: string; descriptor: CapabilityDescriptor }>();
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
    state.conflicts = conflicts;
    return { entries: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)), conflicts };
  })();

  type ManagerArgs = {
    action?: 'search' | 'enable' | 'release';
    query?: string;
    names?: string[];
    offset?: number;
    limit?: number;
    details?: boolean;
  };
  const search = (args: ManagerArgs) => {
    const query = String(args.query ?? '')
      .toLowerCase()
      .trim();
    const words = query.split(/[\s，、,]+/).filter(Boolean);
    const normalized = (text: string) => text.toLowerCase().replace(/[_\-\s]/g, '');
    const matches = authorized
      .map((tool) => ({
        tool,
        score:
          (tool.name.toLowerCase() === query ? 100 : 0) +
          (query && normalized(tool.name).includes(normalized(query)) ? 10 : 0) +
          words.reduce(
            (sum, word) =>
              sum +
              (tool.name.toLowerCase().includes(word)
                ? 3
                : [tool.description, ...(tool.discovery?.keywords ?? []), tool.discovery?.pluginId ?? '']
                      .join(' ')
                      .toLowerCase()
                      .includes(word)
                  ? 1
                  : 0),
            0,
          ),
      }))
      .filter((entry) => !words.length || entry.score > 0)
      .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
    const offset = args.offset ?? 0,
      limit = Math.min(20, Math.max(1, args.limit ?? 10));
    return {
      ok: true,
      data: {
        total: matches.length,
        nextOffset: offset + limit < matches.length ? offset + limit : null,
        tools: matches.slice(offset, offset + limit).map(({ tool }) => ({
          name: tool.name,
          version: tool.version,
          description: tool.description,
          ...(tool.discovery ? { discovery: tool.discovery } : {}),
          ...(args.details ? { parameters: tool.parameters, outputSchema: tool.outputSchema, permissions: tool.permissions } : {}),
          sideEffect: tool.sideEffect,
          enabled: active.some((item) => item.name === tool.name),
        })),
        // 能力索引随工具索引一起返回：模型不必再多记一个 discover_capabilities。
        // 匹配规则沿用旧实现（名称/别名/输入输出/示例 + 自然语句包含），否则"记录个人事项"这类意图会漏。
        capabilities: capabilityIndex.entries
          .map((item) => {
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
            const compact = query.replace(/[\s_\-，、,。:：;；/]+/g, '');
            const names = [item.descriptor.name, ...(item.descriptor.aliases ?? [])]
              .map((value) => value.toLowerCase().replace(/[\s_\-，、,。:：;；/]+/g, ''))
              .filter((value) => value.length >= 2);
            const score =
              (names.some((name) => compact.includes(name)) ? 3 : 0) +
              words.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0);
            return { item, score };
          })
          .filter((entry) => !words.length || entry.score > 0)
          .sort((a, b) => b.score - a.score || a.item.key.localeCompare(b.item.key))
          .slice(0, limit)
          .map(({ item }) => ({
            id: item.key,
            name: item.descriptor.name,
            description: item.descriptor.description,
            tools: item.descriptor.tools.filter((name) => byName.has(name)),
          })),
      },
    };
  };
  const enable = (args: ManagerArgs) => {
    const requested = [...new Set(args.names ?? [])];
    if (!requested.length) return { ok: false, error: 'names 不能为空' };
    // 能力 id 与工具名共用同一入口：少一个工具，就少一次选错的机会。
    const unknown = requested.filter((name) => !byName.has(name));
    const capabilities = unknown.flatMap((id) => capabilityIndex.entries.filter((item) => item.key === id));
    if (capabilities.length !== unknown.length)
      return {
        ok: false,
        error: '包含不存在或未授权的工具或能力',
        failure: { code: 'TOOL_NOT_AUTHORIZED', retryable: false, outcome: 'not_started' as const },
      };
    const names = [...new Set([...requested, ...capabilities.flatMap((item) => item.descriptor.tools)])].filter((name) => byName.has(name));
    for (const name of names) {
      released.delete(name);
      if (!active.some((tool) => tool.name === name)) active.push(toolNamed(byName, name));
    }
    for (const item of capabilities) state.selectedCapabilities.add(item.key);
    active.sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, data: { enabled: names, capabilities: capabilities.map((item) => item.key) } };
  };
  const release = (args: ManagerArgs) => {
    const names = [...new Set(args.names ?? [])].filter((name) => byName.has(name) && !REQUIRED_TOOLS.has(name));
    for (const name of names) released.add(name);
    for (let i = active.length - 1; i >= 0; i--) if (names.includes(active[i].name)) active.splice(i, 1);
    return { ok: true, data: { released: names } };
  };
  active.push({
    version: '2.0.0',
    permissions: [],
    name: 'manage_tools',
    description:
      '管理本任务可见的工具：search 查找已授权工具与能力；enable 按工具名或能力 id 加载；release 从后续模型输入释放 schema。不能扩大权限。',
    sideEffect: 'none',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'enable', 'release'], description: '要执行的管理动作' },
        query: { type: 'string', description: 'search 关键词；省略返回索引' },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'enable/release 的工具名；enable 也可写能力 id',
        },
        offset: { type: 'integer', minimum: 0, description: 'search 分页起点' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'search 返回条数' },
        details: { type: 'boolean', description: 'search 时返回完整参数契约' },
      },
      required: ['action'],
    },
    outputSchema: { type: 'object', properties: { tools: { type: 'array' }, enabled: { type: 'array' } } },
    async handler(args: ManagerArgs) {
      if (args.action === 'search') return search(args);
      if (args.action === 'enable') return enable(args);
      if (args.action === 'release') return release(args);
      return { ok: false, error: 'action 必须是 search / enable / release' };
    },
  });
  let used = active.reduce((sum, tool) => sum + schemaTokens(tool), 0);
  for (const tool of authorized) {
    if (active.includes(tool) || released.has(tool.name) || !(tool.discovery?.initial ?? DEFAULT_SURFACE.includes(tool.name))) continue;
    const tokens = schemaTokens(tool);
    if (used + tokens <= tokenBudget) {
      active.push(tool);
      used += tokens;
    }
  }
  active.sort((a, b) => a.name.localeCompare(b.name));
  return active;
}

/** Rebuild only at model-call boundaries; an issued batch retains its original definitions. */
export function refreshToolCatalog(active: ToolDef[], authorized: ToolDef[], budget: number, initial: string[] = []): void {
  const enabled = [...active.map((tool) => tool.name), ...initial];
  const previous = states.get(active);
  const next = createToolCatalog(authorized, enabled, budget, releasedToolNames(active));
  for (const tool of next.filter((tool) => tool.name === 'manage_tools')) {
    const handler = tool.handler;
    tool.handler = async (args, ctx) => {
      const result = await handler(args, ctx);
      active.splice(0, active.length, ...next);
      return result;
    };
  }
  const nextState = states.get(next);
  if (!nextState) throw new Error('TOOL_CATALOG_STATE_MISSING');
  for (const capability of previous?.selectedCapabilities ?? []) nextState.selectedCapabilities.add(capability);
  states.set(active, nextState);
  active.splice(0, active.length, ...next);
}
