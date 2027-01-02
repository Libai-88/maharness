/** contracts/tool-catalog-manage.ts —— manage_tools 的 enable/release/call 动作纯函数（供 kernel 目录管理器调用）。 */
import { closestNames, resolveCapabilityByAlias, resolveUniqueByName, unknownNameMessage } from './tool-name-match';

interface CapabilityLike {
  key: string;
  descriptor: { name: string; aliases?: string[]; tools: string[] };
}
export interface CatalogRuntimeLike {
  authorized: { name: string }[];
  byName: Map<string, { name: string }>;
  capabilities: CapabilityLike[];
}
export interface CatalogStateLike {
  enabled: Set<string>;
  released: Set<string>;
  selectedCapabilities: Set<string>;
}
export interface ManagerArgsLike {
  action?: 'search' | 'enable' | 'release' | 'call';
  names?: string[];
  name?: string;
  arguments?: unknown;
}

interface Failure {
  ok: false;
  error: string;
  failure?: { code: string; retryable: boolean; outcome: 'not_started' };
}
interface Success {
  ok: true;
  data: Record<string, unknown>;
}
type ManagerResult = Success | Failure;

const notStarted = (code: string, retryable = false) => ({ code, retryable, outcome: 'not_started' as const });
const resolveCatalogTool = (runtime: CatalogRuntimeLike, rawName: string) =>
  runtime.byName.get(rawName) ?? resolveUniqueByName(runtime.authorized, rawName);

export function manageEnable(runtime: CatalogRuntimeLike, state: CatalogStateLike, args: ManagerArgsLike): ManagerResult {
  const requested = [...new Set((args.names ?? []).map((name) => String(name).trim()).filter(Boolean))];
  if (!requested.length) return { ok: false, error: 'names 不能为空' };
  const resolved = requested.map((name) => ({
    raw: name,
    tool: resolveCatalogTool(runtime, name),
    capability: resolveCapabilityByAlias(runtime.capabilities, name),
  }));
  const unknown = resolved.filter((item) => !item.tool && !item.capability);
  if (unknown.length) {
    const hints = closestNames(runtime.authorized, unknown[0]?.raw ?? '', 5);
    return {
      ok: false,
      error: `包含不存在或未授权的工具或能力: ${unknown.map((item) => item.raw).join('、')}${hints.length ? `；你是不是想用: ${hints.join('、')}` : ''}`,
      failure: notStarted('TOOL_NOT_AUTHORIZED'),
    };
  }
  const tools = [
    ...new Set([
      ...resolved.flatMap((item) => (item.tool ? [item.tool.name] : [])),
      ...resolved.flatMap((item) => item.capability?.descriptor.tools ?? []).filter((name) => runtime.byName.has(name)),
    ]),
  ];
  const capabilities = [
    ...new Map(resolved.flatMap((item) => (item.capability ? [[item.capability.key, item.capability] as const] : []))).values(),
  ];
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

export function manageRelease(
  runtime: CatalogRuntimeLike,
  state: CatalogStateLike,
  args: ManagerArgsLike,
  requiredTools: Set<string>,
): ManagerResult {
  const names = [
    ...new Set(
      (args.names ?? [])
        .map((raw) => resolveCatalogTool(runtime, String(raw).trim())?.name)
        .filter((name): name is string => !!name && !requiredTools.has(name)),
    ),
  ];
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
export function manageCall(runtime: CatalogRuntimeLike, state: CatalogStateLike, args: ManagerArgsLike): ManagerResult {
  const rawTarget = typeof args.name === 'string' ? args.name.trim() : '';
  if (!rawTarget) return { ok: false, error: 'call 需要非空 name（目标工具名）' };
  if (!args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments))
    return { ok: false, error: 'call 的 arguments 必须是对象' };
  const resolved = resolveCatalogTool(runtime, rawTarget);
  if (!resolved)
    return {
      ok: false,
      error: unknownNameMessage(runtime.authorized, rawTarget, '工具'),
      failure: notStarted('TOOL_NOT_AUTHORIZED'),
    };
  const target = resolved.name;
  if (!state.enabled.has(target) || state.released.has(target))
    return {
      ok: false,
      error: `工具「${target}」未启用或已释放：请先 manage_tools({action:"enable",names:["${target}"]}) 再 call`,
      failure: notStarted('TOOL_NOT_ENABLED'),
    };
  return {
    ok: false,
    error: 'manage_tools.call 需经工具执行链路解包执行；请直接发起目标工具调用',
    failure: notStarted('TOOL_CALL_REQUIRES_PREFLIGHT'),
  };
}
