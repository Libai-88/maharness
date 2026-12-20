import type { ToolDef } from './types';
import {
  CATALOG_MANAGER_TOOLS,
  type CapabilityEntry,
  type CatalogRuntime,
  type CatalogState,
  createManagerTool,
  indexCapabilities,
  isOnDemand,
  normalizeAuthorized,
  REQUIRED_TOOLS,
  schemaTokens,
} from './tool-discovery-manager';

export { CATALOG_MANAGER_TOOLS } from './tool-discovery-manager';

/**
 * 默认模型面（surface）：一个 shell 原语 + 七个文件原语。
 * 其余能力不进首轮 schema，由 manage_tools 按需加载——
 * 这是「脚手架」定位的结构性约束，不要往这里加专用工具（见 docs/CAPABILITY-BUDGET.md）。
 */
const DEFAULT_TOOLS = new Set(['powershell_execute', 'list_dir', 'read_file', 'glob', 'grep', 'write_file', 'edit_file', 'delete_file']);
/** 对外只读视图：给预算检查脚本与回归测试用，避免它们各自维护一份清单。 */
export const DEFAULT_SURFACE: readonly string[] = [...DEFAULT_TOOLS].sort();
const OBSERVATION_TOOLS = new Set(['list_dir', 'glob', 'grep', 'read_file']);
const MANAGERS = CATALOG_MANAGER_TOOLS;

const states = new WeakMap<ToolDef[], CatalogState>();
export const toolCatalogBudget = (contextWindow: number) => Math.min(4096, Math.max(0, Math.floor(contextWindow * 0.85 * 0.1)));
export const releasedToolNames = (active: ToolDef[]) => [...(states.get(active)?.released ?? [])].sort();
/** 当前可调用（已启用且未释放）的工具名；checkpoint 恢复用它，而不是 payload 名字。 */
export const enabledToolNames = (active: readonly ToolDef[]): string[] => {
  const state = states.get(active as ToolDef[]);
  return state ? [...state.enabled].sort() : active.map((tool) => tool.name).sort();
};
export const selectedCapabilityNames = (active: ToolDef[]) => [...(states.get(active)?.selectedCapabilities ?? [])].sort();
export const capabilityConflicts = (active: ToolDef[]) => [...(states.get(active)?.conflicts ?? [])];

/** 目标工具当前是否可调用：非目录模式（无 state）一律可调用；管理器自身始终可用。 */
export function catalogToolEnabled(active: readonly ToolDef[], name: string): boolean {
  const state = states.get(active as ToolDef[]);
  if (!state) return true;
  if (MANAGERS.has(name)) return true;
  return state.enabled.has(name) && !state.released.has(name);
}

/** 首轮工具名选择纯函数：只算名字与预算，不构造 manager/capability schema。
 *  运行准备阶段用它给 persona 激活提供工具面，完整目录仍由执行循环按需构建一次。 */
export function firstTurnToolNames(authorized: ToolDef[], tokenBudget = 4096): string[] {
  const { list } = normalizeAuthorized(authorized);
  const small = list.reduce((sum, tool) => sum + schemaTokens(tool), 0) <= tokenBudget;
  const names = small
    ? list.map((tool) => tool.name)
    : list
        .filter((tool) => REQUIRED_TOOLS.has(tool.name) || (!isOnDemand(tool) && OBSERVATION_TOOLS.has(tool.name)))
        .map((tool) => tool.name)
        .concat('manage_tools');
  return names.sort((a, b) => a.localeCompare(b));
}

/** The catalog only contains capabilities already authorized for this run. */
export function createToolCatalog(
  authorized: ToolDef[],
  restoredEnabled: string[] = [],
  tokenBudget = 4096,
  restoredReleased: string[] = [],
): ToolDef[] {
  const { list, byName } = normalizeAuthorized(authorized);
  const released = new Set(restoredReleased.filter((name) => !REQUIRED_TOOLS.has(name) && !MANAGERS.has(name)));
  const restored = new Set(restoredEnabled.filter((name) => byName.has(name) && !released.has(name)));
  const small = list.reduce((sum, tool) => sum + schemaTokens(tool), 0) <= tokenBudget;
  const indexed = { entries: [] as CapabilityEntry[], conflicts: [] as { capabilityId: string; shadowedBy: string }[] };
  const runtime: CatalogRuntime = { authorized: list, byName, capabilities: indexed.entries };
  if (small && released.size === 0 && list.every((tool) => !isOnDemand(tool))) {
    const active = list.slice();
    const state: CatalogState = {
      enabled: new Set(list.map((tool) => tool.name)),
      released,
      selectedCapabilities: new Set(),
      conflicts: indexed.conflicts,
      runtime,
      small: true,
    };
    states.set(active, state);
    return active;
  }
  // 首轮冻结面：required/观察工具（预算小目录时全量）→ manage_tools → 默认面/initial（预算内）。
  const active = list.filter(
    (tool) =>
      REQUIRED_TOOLS.has(tool.name) || (!released.has(tool.name) && !isOnDemand(tool) && (OBSERVATION_TOOLS.has(tool.name) || small)),
  );
  const state: CatalogState = {
    enabled: new Set(active.map((tool) => tool.name)),
    released,
    selectedCapabilities: new Set(),
    conflicts: indexed.conflicts,
    runtime,
    small: false,
  };
  states.set(active, state);
  const capabilityIndex = indexCapabilities(list);
  runtime.capabilities = capabilityIndex.entries;
  state.conflicts = capabilityIndex.conflicts;
  active.push(createManagerTool(runtime, state));
  let used = active.reduce((sum, tool) => sum + schemaTokens(tool), 0);
  for (const tool of list) {
    if (active.includes(tool) || released.has(tool.name) || !(tool.discovery?.initial ?? DEFAULT_SURFACE.includes(tool.name))) continue;
    const tokens = schemaTokens(tool);
    if (used + tokens <= tokenBudget) {
      active.push(tool);
      used += tokens;
    }
  }
  active.sort((a, b) => a.name.localeCompare(b.name));
  for (const tool of active) if (!MANAGERS.has(tool.name)) state.enabled.add(tool.name);
  for (const name of restored) state.enabled.add(name);
  return Object.freeze(active) as ToolDef[];
}

/**
 * 刷新授权表与目录搜索可见性：payload（active 数组内容/顺序/引用）保持冻结，
 * enable/release 只改 CatalogState；授权集合未变化时直接 no-op。
 */
export function refreshToolCatalog(active: ToolDef[], authorized: ToolDef[], budget: number, initial: string[] = []): void {
  const state = states.get(active);
  if (!state) {
    // 非目录数组（旧调用方直接传入的普通工具数组）：维持旧语义替换内容。
    const next = createToolCatalog(authorized, initial, budget, []);
    const nextState = states.get(next);
    if (nextState) states.set(active, nextState);
    active.splice(0, active.length, ...next);
    return;
  }
  const { list, byName } = normalizeAuthorized(authorized);
  const sameAuthorized =
    list.length === state.runtime.authorized.length &&
    list.every(
      (tool, index) =>
        tool === state.runtime.authorized[index] ||
        JSON.stringify({ ...tool, handler: undefined }) === JSON.stringify({ ...state.runtime.authorized[index], handler: undefined }),
    );
  const freshInitial = initial.filter((name) => byName.has(name) && !state.released.has(name) && !state.enabled.has(name));
  if (sameAuthorized && freshInitial.length === 0) return;
  if (state.small) {
    // 小目录直通模式没有 manage_tools，新增授权工具只能随 payload 同步（保持全量直通）。
    const next = createToolCatalog(list, [...state.enabled, ...initial], budget, releasedToolNames(active));
    const nextState = states.get(next);
    if (nextState) states.set(active, nextState);
    active.splice(0, active.length, ...next);
    return;
  }
  state.runtime.authorized = list;
  state.runtime.byName = byName;
  const indexed = indexCapabilities(list);
  state.runtime.capabilities = indexed.entries;
  state.conflicts = indexed.conflicts;
  for (const name of [...state.enabled]) if (!byName.has(name)) state.enabled.delete(name);
  for (const tool of active) if (byName.has(tool.name) && !state.released.has(tool.name)) state.enabled.add(tool.name);
  for (const name of freshInitial) state.enabled.add(name);
}
