// ui/e2e/security-fixture.ts —— 设置页 E2E 的统一权限与审计中心假数据（只用于前端交互与可访问性验证）。
const NOW = Date.UTC(2026, 11, 27, 8, 0, 0);

function buildTools() {
  return {
    total: 2,
    active: 2,
    shadowed: 0,
    highRisk: 1,
    approvalRequired: 1,
    byRisk: { high: 1, medium: 0, low: 1 },
    items: [
      {
        name: 'run_shell',
        pluginId: 'core',
        domain: 'shell',
        risk: 'high',
        approval: true,
        dynamicApproval: false,
        sideEffect: 'exec',
        contentTrust: 'untrusted',
        shadowedBy: null,
      },
      {
        name: 'read_file',
        pluginId: 'core',
        domain: 'files',
        risk: 'low',
        approval: false,
        dynamicApproval: false,
        sideEffect: 'read',
        contentTrust: 'trusted',
        shadowedBy: null,
      },
    ],
  };
}

function buildPlugins() {
  return {
    total: 1,
    started: 1,
    error: 0,
    items: [
      {
        id: 'design-plugin',
        name: '示例插件',
        version: '1.0.0',
        state: 'started',
        watched: true,
        essential: false,
        error: null,
        execution: 'in-process',
        permissions: { filesystem: 'workspace', network: 'allowlist', networkAllowlist: ['api.example.com'], process: false },
        declaredCapabilities: 2,
      },
    ],
  };
}

function buildMcp() {
  return {
    total: 1,
    connected: 1,
    error: 0,
    items: [
      {
        name: 'local-docs',
        type: 'stdio',
        state: 'connected',
        tools: 3,
        skippedTools: 0,
        disabledTools: 1,
        policies: { search_docs: { enabled: true } },
        toolStates: { search_docs: 'enabled' },
        health: { state: 'ready' },
        auth: { state: 'none' },
        error: null,
      },
    ],
  };
}

function buildRules() {
  return {
    available: true,
    files: ['user-policy.json'],
    blanketAllow: [],
    errors: [],
    counts: { total: 1, enabled: 1, allow: 0, deny: 0, requireApproval: 1 },
    items: [{ id: 'rule-shell-approval', effect: 'require_approval', tool: 'run_shell', reason: '执行命令前需确认', enabled: true }],
  };
}

function buildVaultEntry() {
  return {
    ref: 'coding/github-token',
    masked: 'ghp_••••••••1234',
    updatedAt: NOW - 3600_000,
    createdAt: NOW - 86_400_000,
    rotatedAt: NOW - 3600_000,
    rotationCount: 1,
    version: 2,
  };
}

function buildSecrets() {
  return {
    providerCredentials: [
      {
        id: 'design',
        label: '设计模型',
        protocol: 'openai',
        enabled: true,
        hasKey: true,
        apiKeyMasked: 'sk-••••••••9f2a',
        keyBroken: false,
        keyBrokenReason: null,
        updatedAt: NOW - 7200_000,
      },
    ],
    vault: { available: true, entries: [buildVaultEntry()], error: null },
  };
}

function buildAudit() {
  const events = [
    {
      id: 2,
      occurredAt: NOW - 120_000,
      outcome: 'granted' as const,
      subject: 'token',
      capability: 'secret.rotate',
      object: 'vault:coding/github-token',
      reason: 'ghp_••••••••1234 · v2',
    },
    {
      id: 1,
      occurredAt: NOW - 3600_000,
      outcome: 'denied' as const,
      subject: 'token',
      capability: 'http.mutation',
      object: 'POST /api/runs',
      reason: 'invalid mutation token',
    },
  ];
  const stats = {
    total: 2,
    last24h: 2,
    lastAt: NOW - 120_000,
    byOutcome: { granted: 1, denied: 1, connected: 0, disconnected: 0 },
    capabilities: ['http.mutation', 'secret.rotate'],
  };
  return { events, stats };
}

export function securityCenterFixture() {
  const secrets = buildSecrets();
  const audit = buildAudit();
  const center = {
    generatedAt: NOW,
    workspace: {
      workspace: 'D:/workspace',
      profile: 'standard',
      revision: 0,
      pluginDevelopment: { enabled: false, permissions: ['workspace.read', 'workspace.write'], dependencies: [] },
    },
    tools: buildTools(),
    plugins: buildPlugins(),
    mcp: buildMcp(),
    rules: buildRules(),
    network: { browserAllowPrivate: false, mcpRegistryAllowPrivate: false, mcpAllowPrivateServers: [] },
    secrets,
    audit: audit.stats,
  };
  return {
    center,
    secrets,
    auditPage: { events: audit.events, total: 2, limit: 25, offset: 0, generatedAt: NOW },
  };
}
