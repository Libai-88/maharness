// server/security-center/snapshot.ts —— 统一权限中心快照：只读聚合工具/插件/MCP/规则/网络/密钥元数据。
// 硬约束：绝不返回任何密钥明文或密文；provider 只出掩码，保管库只出 ref/masked/版本/时间。
import type { Kernel } from '../../kernel';
import { toolDomain } from '../../kernel/tool-domain';
import type { PolicyRule } from '../../kernel/rules';
import { VaultUnavailableError, type VaultEntryView } from '../cards/secret-vault';
import { maskKey } from '../http/security';
import type { RouteStore } from '../store/ports';

interface VaultReader {
  available(): boolean;
  list(tenantId: string): VaultEntryView[];
}

interface PolicyPostureView {
  available: boolean;
  files: string[];
  blanketAllow: { file: string; tool: string; id: string }[];
}

interface SecurityCenterInput {
  kernel: Kernel;
  store: Pick<RouteStore, 'listProviders' | 'authorizationAuditStats'>;
  tenantId: string;
  workspace: unknown;
  policy: PolicyPostureView;
  vault: VaultReader | undefined;
}

export function providerCredentialInventory(store: Pick<RouteStore, 'listProviders'>) {
  return store.listProviders().map((row) => {
    const broken = Boolean(row.keyBroken);
    return {
      id: row.id,
      label: row.label,
      protocol: row.protocol ?? 'openai',
      enabled: Boolean(row.enabled),
      hasKey: Boolean(row.apiKey) && !broken,
      apiKeyMasked: broken ? '••••' : maskKey(row.apiKey),
      keyBroken: broken,
      keyBrokenReason: row.keyBrokenReason ?? null,
      updatedAt: row.updatedAt,
    };
  });
}

export function vaultInventory(vault: VaultReader | undefined, tenantId: string) {
  if (!vault) return { available: false, entries: [] as VaultEntryView[], error: '密钥保管库服务尚未就绪' };
  if (!vault.available()) return { available: false, entries: [] as VaultEntryView[], error: new VaultUnavailableError().message };
  try {
    return { available: true, entries: vault.list(tenantId), error: null };
  } catch (error) {
    return {
      available: false,
      entries: [] as VaultEntryView[],
      error: error instanceof Error ? error.message : '密钥保管库不可读',
    };
  }
}

export function toolInventory(kernel: Kernel) {
  const items = kernel.plugins
    .toolCatalog()
    .map((entry) => ({
      name: entry.tool.name,
      pluginId: entry.pluginId,
      domain: toolDomain(entry.tool.name),
      risk: entry.tool.risk ?? 'low',
      approval: entry.tool.approval ?? false,
      dynamicApproval: typeof entry.tool.assessApproval === 'function',
      sideEffect: entry.tool.sideEffect ?? 'external',
      contentTrust: entry.tool.contentTrust ?? 'trusted',
      shadowedBy: entry.shadowedBy ?? null,
    }))
    .sort(
      (a, b) =>
        Number(Boolean(a.shadowedBy)) - Number(Boolean(b.shadowedBy)) || b.risk.localeCompare(a.risk) || a.name.localeCompare(b.name),
    );
  const active = items.filter((item) => !item.shadowedBy);
  return {
    total: items.length,
    active: active.length,
    shadowed: items.length - active.length,
    highRisk: active.filter((item) => item.risk === 'high').length,
    approvalRequired: active.filter((item) => item.approval || item.dynamicApproval).length,
    byRisk: {
      high: active.filter((item) => item.risk === 'high').length,
      medium: active.filter((item) => item.risk === 'medium').length,
      low: active.filter((item) => item.risk === 'low').length,
    },
    items,
  };
}

function runtimeView(
  runtime:
    | {
        filesystem?: string;
        network?: string;
        networkAllowlist?: string[];
        process?: boolean;
      }
    | undefined,
) {
  if (!runtime) return null;
  return {
    filesystem: runtime.filesystem ?? 'unspecified',
    network: runtime.network ?? 'unspecified',
    networkAllowlist: Array.isArray(runtime.networkAllowlist) ? runtime.networkAllowlist.slice(0, 50) : [],
    process: Boolean(runtime.process),
  };
}

function declaredCapabilityCount(capabilities: Partial<Record<string, string[]>> | undefined): number {
  if (!capabilities) return 0;
  return Object.values(capabilities).reduce((sum, names) => sum + (Array.isArray(names) ? names.length : 0), 0);
}

export function pluginInventory(kernel: Kernel) {
  const items = kernel.plugins.list().map(({ manifest, state, error, watched }) => ({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    state,
    watched: Boolean(watched),
    essential: Boolean(manifest.essential),
    error: error ? error.slice(0, 300) : null,
    execution: manifest.execution?.mode === 'process' ? 'process' : 'in-process',
    permissions: runtimeView(manifest.permissions?.runtime),
    declaredCapabilities: declaredCapabilityCount(manifest.permissions?.capabilities),
  }));
  return {
    total: items.length,
    started: items.filter((item) => item.state === 'started').length,
    error: items.filter((item) => item.state === 'error').length,
    items,
  };
}

function safeObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function mcpItem(raw: unknown) {
  const item = safeObject(raw);
  if (!item) return null;
  return {
    name: String(item.name ?? ''),
    type: String(item.type ?? 'unknown'),
    state: String(item.state ?? 'unknown'),
    tools: typeof item.tools === 'number' ? item.tools : 0,
    skippedTools: typeof item.skippedTools === 'number' ? item.skippedTools : 0,
    disabledTools: typeof item.disabledTools === 'number' ? item.disabledTools : 0,
    policies: safeObject(item.policies) ?? {},
    toolStates: safeObject(item.toolStates) ?? {},
    health: safeObject(item.health),
    auth: safeObject(item.auth),
    error: typeof item.error === 'string' ? item.error.slice(0, 300) : null,
  };
}

export function mcpInventory(kernel: Kernel) {
  const service = kernel.plugins.resolveService('service:mcp-status') as { snapshot?: () => unknown } | undefined;
  const raw = service?.snapshot?.();
  const items = (Array.isArray(raw) ? raw : []).map(mcpItem).filter((item): item is NonNullable<typeof item> => Boolean(item));
  return {
    total: items.length,
    connected: items.filter((item) => item.state === 'connected').length,
    error: items.filter((item) => item.state === 'error').length,
    items,
  };
}

export function ruleInventory(kernel: Kernel, posture: PolicyPostureView) {
  const service = kernel.plugins.resolveService('service:rules') as { policy?: () => PolicyRule[]; errors?: () => string[] } | undefined;
  let rules: PolicyRule[] = [];
  let errors: string[] = [];
  try {
    rules = service?.policy?.() ?? [];
    errors = service?.errors?.() ?? [];
  } catch (error) {
    errors = [error instanceof Error ? error.message : '规则策略读取失败'];
  }
  const items = rules.map((rule) => ({
    id: rule.id,
    effect: rule.effect,
    tool: rule.tool,
    reason: rule.reason ?? null,
    enabled: rule.enabled !== false,
    ...(rule.argPattern ? { argPattern: rule.argPattern } : {}),
    ...(rule.pathPattern ? { pathPattern: rule.pathPattern } : {}),
  }));
  return {
    available: Boolean(service),
    files: posture.files,
    blanketAllow: posture.blanketAllow,
    errors,
    counts: {
      total: items.length,
      enabled: items.filter((item) => item.enabled).length,
      allow: items.filter((item) => item.enabled && item.effect === 'allow').length,
      deny: items.filter((item) => item.enabled && item.effect === 'deny').length,
      requireApproval: items.filter((item) => item.enabled && item.effect === 'require-approval').length,
    },
    items,
  };
}

export function networkInventory(kernel: Kernel) {
  const servers = kernel.config.get<Record<string, { allowPrivate?: boolean }>>('mcp.servers', {});
  const privateServers = Object.entries(servers ?? {})
    .filter(([, cfg]) => Boolean(cfg?.allowPrivate))
    .map(([name]) => name)
    .sort();
  return {
    browserAllowPrivate: kernel.config.get<boolean>('browser.allowPrivate', false),
    mcpRegistryAllowPrivate: kernel.config.get<boolean>('mcp.registry.allowPrivate', false),
    mcpAllowPrivateServers: privateServers,
  };
}

export function buildCenterSnapshot(input: SecurityCenterInput) {
  return {
    generatedAt: Date.now(),
    workspace: input.workspace ?? null,
    tools: toolInventory(input.kernel),
    plugins: pluginInventory(input.kernel),
    mcp: mcpInventory(input.kernel),
    rules: ruleInventory(input.kernel, input.policy),
    network: networkInventory(input.kernel),
    secrets: {
      providerCredentials: providerCredentialInventory(input.store),
      vault: vaultInventory(input.vault, input.tenantId),
    },
    audit: input.store.authorizationAuditStats(),
  };
}
