// ui/src/security-types.ts —— 统一权限与审计中心的响应类型（服务端 /api/security/* 契约）。
export interface VaultEntryView {
  ref: string;
  masked: string;
  updatedAt: number;
  createdAt: number;
  rotatedAt: number | null;
  rotationCount: number;
  version: number;
}

export interface ProviderCredentialView {
  id: string;
  label: string;
  protocol: string;
  enabled: boolean;
  hasKey: boolean;
  apiKeyMasked: string;
  keyBroken: boolean;
  keyBrokenReason: string | null;
  updatedAt: number;
}

export interface VaultInventory {
  available: boolean;
  entries: VaultEntryView[];
  error: string | null;
}

export interface SecretInventory {
  providerCredentials: ProviderCredentialView[];
  vault: VaultInventory;
}

export interface SecurityCenter {
  generatedAt: number;
  workspace: {
    workspace: string;
    profile: 'standard' | 'developer';
    revision: number;
    pluginDevelopment?: { enabled: boolean; permissions: string[]; dependencies: string[] };
  } | null;
  tools: {
    total: number;
    active: number;
    shadowed: number;
    highRisk: number;
    approvalRequired: number;
    byRisk: { high: number; medium: number; low: number };
    items: {
      name: string;
      pluginId: string;
      domain: string;
      risk: string;
      approval: boolean;
      dynamicApproval: boolean;
      sideEffect: string;
      contentTrust: string;
      shadowedBy: string | null;
    }[];
  };
  plugins: {
    total: number;
    started: number;
    error: number;
    items: {
      id: string;
      name: string;
      version: string;
      state: string;
      watched: boolean;
      essential: boolean;
      error: string | null;
      execution: string;
      permissions: { filesystem: string; network: string; networkAllowlist: string[]; process: boolean } | null;
      declaredCapabilities: number;
    }[];
  };
  mcp: {
    total: number;
    connected: number;
    error: number;
    items: {
      name: string;
      type: string;
      state: string;
      tools: number;
      skippedTools: number;
      disabledTools: number;
      policies: Record<string, unknown>;
      toolStates: Record<string, unknown>;
      health: Record<string, unknown> | null;
      auth: Record<string, unknown> | null;
      error: string | null;
    }[];
  };
  rules: {
    available: boolean;
    files: string[];
    blanketAllow: { file: string; tool: string; id: string }[];
    errors: string[];
    counts: { total: number; enabled: number; allow: number; deny: number; requireApproval: number };
    items: {
      id: string;
      effect: string;
      tool: string;
      reason: string | null;
      enabled: boolean;
      argPattern?: string;
      pathPattern?: string;
    }[];
  };
  network: { browserAllowPrivate: boolean; mcpRegistryAllowPrivate: boolean; mcpAllowPrivateServers: string[] };
  secrets: SecretInventory;
  audit: {
    total: number;
    last24h: number;
    lastAt: number | null;
    byOutcome: { granted: number; denied: number; connected: number; disconnected: number };
    capabilities: string[];
  };
}

export interface AuditEvent {
  id: number;
  occurredAt: number;
  outcome: 'granted' | 'denied' | 'connected' | 'disconnected';
  subject: string;
  capability: string;
  object: string;
  reason: string | null;
}

export interface AuditPage {
  events: AuditEvent[];
  total: number;
  limit: number;
  offset: number;
  generatedAt?: number;
}

export interface AuditQueryParams {
  q?: string;
  outcome?: string;
  capability?: string;
  from?: number;
  to?: number;
  limit?: number;
  offset?: number;
}
