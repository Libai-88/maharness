import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SecurityCenter } from '../security-types';
import { securityCenterApi } from '../security-api';
import AuditLogCard from '../components/security-center/AuditLogCard';
import SecretsCard from '../components/security-center/SecretsCard';
import SecurityCenterSection from '../components/security-center/SecurityCenterSection';

vi.mock('../security-api', () => ({
  securityCenterApi: {
    get: vi.fn(),
    secrets: vi.fn(),
    audit: vi.fn(),
    exportAudit: vi.fn(),
    rotateVault: vi.fn(),
    revokeVault: vi.fn(),
  },
}));
vi.mock('../components/SettingsSecuritySection', () => ({ default: () => <div data-testid="security-posture-stub" /> }));
vi.mock('../components/WorkspacePermissions', () => ({ default: () => <div data-testid="workspace-permissions-stub" /> }));

const now = Date.UTC(2026, 11, 27, 8, 0, 0);
const center: SecurityCenter = {
  generatedAt: now,
  workspace: { workspace: 'D:/workspace', profile: 'standard', revision: 0 },
  tools: {
    total: 1,
    active: 1,
    shadowed: 0,
    highRisk: 1,
    approvalRequired: 1,
    byRisk: { high: 1, medium: 0, low: 0 },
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
    ],
  },
  plugins: {
    total: 1,
    started: 1,
    error: 0,
    items: [
      {
        id: 'demo',
        name: '示例插件',
        version: '1.0.0',
        state: 'started',
        watched: false,
        essential: false,
        error: null,
        execution: 'in-process',
        permissions: null,
        declaredCapabilities: 1,
      },
    ],
  },
  mcp: {
    total: 1,
    connected: 1,
    error: 0,
    items: [
      {
        name: 'local-docs',
        type: 'stdio',
        state: 'connected',
        tools: 2,
        skippedTools: 0,
        disabledTools: 0,
        policies: {},
        toolStates: {},
        health: null,
        auth: null,
        error: null,
      },
    ],
  },
  rules: {
    available: true,
    files: ['user-policy.json'],
    blanketAllow: [],
    errors: [],
    counts: { total: 1, enabled: 1, allow: 0, deny: 0, requireApproval: 1 },
    items: [{ id: 'r1', effect: 'require_approval', tool: 'run_shell', reason: '确认', enabled: true }],
  },
  network: { browserAllowPrivate: false, mcpRegistryAllowPrivate: false, mcpAllowPrivateServers: [] },
  secrets: {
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
        updatedAt: now - 3600_000,
      },
    ],
    vault: {
      available: true,
      entries: [
        {
          ref: 'coding/github-token',
          masked: 'ghp_••••••••1234',
          updatedAt: now - 3600_000,
          createdAt: now - 86_400_000,
          rotatedAt: now - 3600_000,
          rotationCount: 1,
          version: 2,
        },
      ],
      error: null,
    },
  },
  audit: {
    total: 1,
    last24h: 1,
    lastAt: now - 60_000,
    byOutcome: { granted: 1, denied: 0, connected: 0, disconnected: 0 },
    capabilities: ['secret.rotate'],
  },
};
const auditPage = {
  events: [
    {
      id: 1,
      occurredAt: now - 60_000,
      outcome: 'granted' as const,
      subject: 'token',
      capability: 'secret.rotate',
      object: 'vault:coding/github-token',
      reason: 'ghp_••••••••1234 · v2',
    },
  ],
  total: 1,
  limit: 25,
  offset: 0,
};

const api = vi.mocked(securityCenterApi);

describe('统一权限与审计中心界面', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue(center);
    api.audit.mockResolvedValue(auditPage);
    api.rotateVault.mockResolvedValue({
      ok: true,
      entry: { ...center.secrets.vault.entries[0], version: 3, rotationCount: 2, rotatedAt: now },
    });
    api.revokeVault.mockResolvedValue({ ok: true });
    api.exportAudit.mockResolvedValue({ blob: new Blob(['csv']), filename: 'maharness-audit.csv' });
    URL.createObjectURL = vi.fn(() => 'blob:audit');
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();
  });

  it('总览加载快照并渲染工具、插件、MCP、密钥与审计', async () => {
    render(<SecurityCenterSection />);
    expect((await screen.findByTestId('security-tools')).textContent).toContain('run_shell');
    expect(screen.getByTestId('security-plugins').textContent).toContain('示例插件');
    expect(screen.getByTestId('security-mcp').textContent).toContain('local-docs');
    expect(screen.getByTestId('security-secrets').textContent).toContain('coding/github-token');
    expect(screen.getByTestId('security-audit').textContent).toContain('secret.rotate');
    expect(screen.getByTestId('workspace-permissions-stub')).toBeTruthy();
  });

  it('轮换保管库密钥后刷新快照并调用真实轮换接口', async () => {
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<SecretsCard inventory={center.secrets} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: '轮换 coding/github-token' }));
    fireEvent.change(screen.getByLabelText('新的密钥值'), { target: { value: 'ghp_new_secret_9999' } });
    fireEvent.click(screen.getByRole('button', { name: '确认轮换' }));
    await waitFor(() => expect(api.rotateVault).toHaveBeenCalledWith('coding/github-token', 'ghp_new_secret_9999'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('审计筛选、查询与 CSV 导出走同一组过滤条件', async () => {
    render(<AuditLogCard stats={center.audit} />);
    expect(await screen.findByText('vault:coding/github-token')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('搜索审计'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => expect(api.audit).toHaveBeenCalledWith(expect.objectContaining({ q: 'secret', offset: 0, limit: 25 })));
    fireEvent.click(screen.getByRole('button', { name: /导出 CSV/ }));
    await waitFor(() => expect(api.exportAudit).toHaveBeenCalledWith(expect.objectContaining({ q: 'secret', limit: 500 }), 'csv'));
  });
});
