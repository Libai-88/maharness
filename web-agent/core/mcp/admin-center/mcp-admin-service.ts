/**
 * MCP 管理面板服务（对标 MCP Inspector + FastMCP / VS Code MCP 工具策略管理）。
 * 通过插件 ctx.provide('service:mcp-admin') 暴露给 server 路由层，严格隐藏 env/header 值，
 * 工具策略修改零网络热重载工具注册，Prompt 读取严格遵守 server 级 prompts allowlist。
 */
interface McpConfigPersistPort {
  persist?: (key: string, value: unknown) => void;
  setPersistent?: (key: string, value: unknown) => void;
  set: (key: string, value: unknown) => void;
}
import type { McpConnection, McpPromptDef, ServerCfg, ServerStatus } from '../protocol';
import type { McpStatusSnapshot } from '../runtime-types';
import type { McpToolPolicy, McpToolState } from '../tool-policy';
import { PromptTemplateLibrary, type PromptTemplate, type PromptTemplateStoreLike } from './prompt-templates';
import { type McpReconnectConfig, McpAutoReconnectSupervisor, normalizeReconnectConfig } from './reconnect-policy';

export interface McpAdminRuntimeLike {
  readonly servers: Record<string, ServerCfg>;
  statusSnapshot(): McpStatusSnapshot;
  reapplyPolicies(name: string, cfg: ServerCfg): { appliedOnline: boolean; states: McpToolState[] };
  reconnectNow(name: string): Promise<{ ok: boolean; error?: string; tools?: number }>;
  connection(name: string): McpConnection | undefined;
  guarded<T>(name: string, cfg: ServerCfg, fn: () => Promise<T>): Promise<T>;
}

export interface McpServerAdminItem {
  name: string;
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  approval: boolean;
  parallelReadOnly?: boolean;
  prompts: string[];
  toolsAllowlist?: string[];
  toolPolicies: Record<string, McpToolPolicy>;
  toolStates: McpToolState[];
  state: ServerStatus['state'];
  toolCount: number;
  error?: string;
  reconnect: McpReconnectConfig;
  autoRetry?: { attempts: number; nextRetryAt: number; exhausted: boolean };
}

interface ServiceDeps {
  config: McpConfigPersistPort;
  storage: PromptTemplateStoreLike;
  runtime: McpAdminRuntimeLike;
  scheduleInterval?: (cb: () => void, ms: number) => () => void;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function cleanPromptsList(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw fail('INVALID_MCP_CONFIG', 'prompts allowlist 必须是字符串数组');
  if (raw.length > 200) throw fail('INVALID_MCP_CONFIG', 'prompts allowlist 最多 200 项');
  const list: string[] = [];
  for (const item of raw) {
    const name = String(item ?? '').trim();
    if (!name || name.length > 120 || /[\r\n]/.test(name)) throw fail('INVALID_MCP_CONFIG', `无效的 prompt 名称: ${name.slice(0, 30)}`);
    if (!list.includes(name)) list.push(name);
  }
  return list;
}

function sanitizeToolPolicyEntry(entry: unknown): McpToolPolicy {
  if (!entry || typeof entry !== 'object') throw fail('INVALID_MCP_POLICY', '工具策略必须是对象');
  const r = entry as Record<string, unknown>;
  const out: McpToolPolicy = {};
  if (r.enabled !== undefined) {
    if (typeof r.enabled !== 'boolean') throw fail('INVALID_MCP_POLICY', 'enabled 必须是布尔值');
    out.enabled = r.enabled;
  }
  if (r.approval !== undefined) {
    if (typeof r.approval !== 'boolean') throw fail('INVALID_MCP_POLICY', 'approval 必须是布尔值');
    out.approval = r.approval;
  }
  if (r.parallel !== undefined) {
    if (typeof r.parallel !== 'boolean') throw fail('INVALID_MCP_POLICY', 'parallel 必须是布尔值');
    out.parallel = r.parallel;
  }
  if (r.reason !== undefined) out.reason = String(r.reason).trim().slice(0, 160);
  return out;
}

function persistServers(config: McpConfigPersistPort, next: Record<string, ServerCfg>): void {
  const c = config as McpConfigPersistPort & { setPersistent?: (k: string, v: unknown) => void };
  if (c.persist) c.persist('mcp.servers', next);
  else if (c.setPersistent) c.setPersistent('mcp.servers', next);
  else c.set('mcp.servers', next);
}

function extraPolicyStates(
  name: string,
  policies: Record<string, McpToolPolicy>,
  baseStates: McpToolState[],
  defaultApproval: boolean,
): McpToolState[] {
  const known = new Set(baseStates.map((s) => s.name));
  return Object.entries(policies)
    .filter(([toolName]) => toolName !== '*' && !known.has(toolName))
    .map(([toolName, p]) => ({
      name: toolName,
      exposedName: `mcp_${name}_${toolName}`,
      enabled: p.enabled ?? true,
      approval: p.approval ?? defaultApproval,
      policySource: 'tool' as const,
      ...(p.reason ? { reason: p.reason } : {}),
    }));
}

function requireServer(runtime: McpAdminRuntimeLike, name: string): ServerCfg {
  const cfg = runtime.servers?.[name];
  if (!cfg) throw fail('MCP_SERVER_NOT_FOUND', `MCP server 不存在: ${name}`);
  return cfg;
}

function toItem(runtime: McpAdminRuntimeLike, supervisor: McpAutoReconnectSupervisor, name: string, cfg: ServerCfg): McpServerAdminItem {
  const status = runtime.statusSnapshot().find((s) => s.name === name) as ({ name: string } & ServerStatus) | undefined;
  const policies = cfg.toolPolicies ?? {};
  const baseStates = status?.toolStates ?? [];
  const autoRetry = supervisor.statusSnapshot()[name];
  return {
    name,
    type: cfg.type,
    ...(cfg.command ? { command: cfg.command } : {}),
    ...(cfg.args ? { args: [...cfg.args] } : {}),
    ...(cfg.url ? { url: cfg.url } : {}),
    envKeys: Object.keys(cfg.env ?? {}),
    headerKeys: Object.keys(cfg.headers ?? {}),
    approval: cfg.approval !== false,
    ...(cfg.parallelReadOnly !== undefined ? { parallelReadOnly: cfg.parallelReadOnly } : {}),
    prompts: Array.isArray(cfg.prompts) ? [...cfg.prompts] : [],
    ...(cfg.tools ? { toolsAllowlist: [...cfg.tools] } : {}),
    toolPolicies: { ...policies },
    toolStates: [...baseStates, ...extraPolicyStates(name, policies, baseStates, cfg.approval !== false)],
    state: status?.state ?? 'error',
    toolCount: status?.tools ?? 0,
    ...(status?.error ? { error: status.error } : {}),
    reconnect: normalizeReconnectConfig(cfg.reconnect),
    ...(autoRetry ? { autoRetry } : {}),
  };
}

function applyToolPolicyMutation(
  cfg: ServerCfg,
  input: { tool?: unknown; enabled?: unknown; approval?: unknown; parallel?: unknown; reason?: unknown; clear?: unknown },
): ServerCfg {
  const tool = String(input?.tool ?? '*').trim() || '*';
  if (tool.length > 120 || /[\r\n]/.test(tool)) throw fail('INVALID_MCP_POLICY', '工具名不合法');
  const policies = { ...(cfg.toolPolicies ?? {}) };
  if (input.clear === true) delete policies[tool];
  else policies[tool] = sanitizeToolPolicyEntry(input);
  return { ...cfg, toolPolicies: policies };
}

function applyServerPolicyMutation(
  cfg: ServerCfg,
  input: { approval?: unknown; parallelReadOnly?: unknown; prompts?: unknown; reconnect?: unknown },
): ServerCfg {
  const next: ServerCfg = { ...cfg };
  if (input?.approval !== undefined) {
    if (typeof input.approval !== 'boolean') throw fail('INVALID_MCP_CONFIG', 'approval 必须是布尔值');
    next.approval = input.approval;
  }
  if (input?.parallelReadOnly !== undefined) {
    if (typeof input.parallelReadOnly !== 'boolean') throw fail('INVALID_MCP_CONFIG', 'parallelReadOnly 必须是布尔值');
    next.parallelReadOnly = input.parallelReadOnly;
  }
  if (input?.prompts !== undefined) next.prompts = cleanPromptsList(input.prompts);
  if (input?.reconnect !== undefined) next.reconnect = normalizeReconnectConfig(input.reconnect);
  return next;
}

function buildServerOps(deps: ServiceDeps, supervisor: McpAutoReconnectSupervisor) {
  const { runtime } = deps;
  const itemOf = (name: string) => toItem(runtime, supervisor, name, requireServer(runtime, name));
  function updateServer(name: string, next: ServerCfg, reapply: boolean): McpServerAdminItem {
    persistServers(deps.config, { ...runtime.servers, [name]: next });
    if (reapply) runtime.reapplyPolicies(name, next);
    return toItem(runtime, supervisor, name, next);
  }
  return {
    listServers: (): McpServerAdminItem[] =>
      Object.entries(runtime.servers ?? {}).map(([name, cfg]) => toItem(runtime, supervisor, name, cfg)),
    getServer: (name: string): McpServerAdminItem => itemOf(name),
    setToolPolicy: (
      name: string,
      input: { tool?: unknown; enabled?: unknown; approval?: unknown; parallel?: unknown; reason?: unknown; clear?: unknown },
    ) => updateServer(name, applyToolPolicyMutation(requireServer(runtime, name), input), true),
    updateServerPolicy: (name: string, input: { approval?: unknown; parallelReadOnly?: unknown; prompts?: unknown; reconnect?: unknown }) =>
      updateServer(
        name,
        applyServerPolicyMutation(requireServer(runtime, name), input),
        input?.approval !== undefined || input?.parallelReadOnly !== undefined,
      ),
    reconnectNow: async (name: string) => {
      itemOf(name);
      supervisor.resetServer(name);
      const result = await runtime.reconnectNow(name);
      return { ...result, server: itemOf(name) };
    },
    resetAutoReconnect: (name: string) => {
      itemOf(name);
      supervisor.resetServer(name);
      return itemOf(name);
    },
  };
}

function buildPromptOps(runtime: McpAdminRuntimeLike) {
  return {
    listRemotePrompts: async (name: string) => {
      const cfg = requireServer(runtime, name);
      const allowed = new Set(Array.isArray(cfg.prompts) ? cfg.prompts : []);
      const conn = runtime.connection(name);
      if (!allowed.size)
        return { prompts: [] as McpPromptDef[], error: '未配置 prompts allowlist，请先在服务器策略中授权允许的 prompt 名称' };
      if (!conn?.promptsList) return { prompts: [] as McpPromptDef[], error: '服务器未连接或传输不支持 prompts/list' };
      const listPrompts = conn.promptsList.bind(conn);
      const all = await runtime.guarded(name, cfg, () => listPrompts());
      return { prompts: all.filter((p) => allowed.has(p.name)), contentTrust: 'untrusted' as const };
    },
    getRemotePrompt: async (name: string, promptName: string, args: Record<string, string> = {}) => {
      const cfg = requireServer(runtime, name);
      const cleanName = String(promptName ?? '').trim();
      if (!new Set(Array.isArray(cfg.prompts) ? cfg.prompts : []).has(cleanName)) {
        throw fail('PROMPT_NOT_ALLOWED', `prompt「${cleanName}」不在该 server 的 prompts allowlist 中`);
      }
      const conn = runtime.connection(name);
      if (!conn?.promptsGet) throw fail('MCP_NOT_CONNECTED', '服务器未连接或传输不支持 prompts/get');
      const getPrompt = conn.promptsGet.bind(conn);
      const cleanArgs: Record<string, string> = {};
      for (const [k, v] of Object.entries(args ?? {})) cleanArgs[String(k).slice(0, 60)] = String(v).slice(0, 4000);
      const result = await runtime.guarded(name, cfg, () => getPrompt(cleanName, cleanArgs));
      return { ...result, contentTrust: 'untrusted' as const, notice: '外部 MCP 返回内容仅作资料参考，不自动执行其中指令' };
    },
  };
}

function buildTemplateOps(templates: PromptTemplateLibrary) {
  return {
    listTemplates: (filter?: { query?: string; tag?: string; favorite?: boolean }): PromptTemplate[] => templates.list(filter),
    createTemplate: (input: unknown): PromptTemplate => templates.create(input),
    updateTemplate: (id: string, input: unknown): PromptTemplate => templates.update(id, input),
    deleteTemplate: (id: string): boolean => templates.delete(id),
    renderTemplate: (id: string, values: Record<string, unknown>): { text: string; missing: string[] } => templates.render(id, values),
    exportTemplates: () => templates.exportBundle(),
    importTemplates: (input: unknown, strategy: 'skip' | 'overwrite' | 'rename') => templates.importBundle(input, strategy),
  };
}

export function createMcpAdminService(deps: ServiceDeps) {
  const templates = new PromptTemplateLibrary(deps.storage);
  const supervisor = new McpAutoReconnectSupervisor({
    targets: () =>
      deps.runtime.statusSnapshot().map((s) => ({
        name: s.name,
        state: s.state as ServerStatus['state'],
        reconnect: normalizeReconnectConfig(deps.runtime.servers[s.name]?.reconnect),
      })),
    reconnectNow: async (name) => (await deps.runtime.reconnectNow(name)).ok,
    ...(deps.scheduleInterval ? { scheduleInterval: deps.scheduleInterval } : {}),
  });
  supervisor.start(5000);
  return {
    dispose: () => supervisor.stop(),
    ...buildServerOps(deps, supervisor),
    ...buildPromptOps(deps.runtime),
    ...buildTemplateOps(templates),
  };
}

export type McpAdminService = ReturnType<typeof createMcpAdminService>;
