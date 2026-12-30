import { api } from './http';

export interface PackageReviewPreview {
  previewId: string;
  sourceKind: 'npm' | 'git' | 'tgz';
  sourceSpec: string;
  registryUrl?: string;
  version: string;
  pluginId: string;
  name: string;
  pluginSha256: string;
  integrity: string;
  permissions: string[];
  addedPermissions: string[];
  removedPermissions: string[];
  riskScore: number;
  riskSeverity: string;
  riskFindings: Array<{ ruleId: string; severity: string; title: string; detail: string; file: string }>;
  lifecycleScripts: Array<{ name: string; command: string }>;
  dependencies: string[];
  blockingErrors: string[];
  warnings: string[];
}

export interface PackageLockEntry {
  pluginId: string;
  version: string;
  sourceKind: string;
  sourceSpec: string;
  integrity: string;
  installedAt: string;
}

export interface ClaudeScanPayload {
  workspace: string;
  agents: Array<{
    slug: string;
    name: string;
    description: string;
    tools: string[];
    model: string;
    sha256: string;
    syncState: string;
    sourceRel: string;
  }>;
  commands: Array<{
    slug: string;
    name: string;
    description: string;
    argumentHint: string;
    sha256: string;
    syncState: string;
    sourceRel: string;
  }>;
  hooks: Array<{ id: string; event: string; matcher: string; command: string; approved: boolean }>;
  settingsWarnings: string[];
}

export const pluginPackagesApi = {
  presets: () =>
    api<{
      defaultRegistry: string;
      presets: Array<{ label: string; url: string }>;
      packages: PackageLockEntry[];
    }>('/api/plugins/packages/presets'),
  registryCheck: (registryUrl: string) =>
    api<{ ok: boolean; registryUrl: string; latencyMs: number; error?: string }>('/api/plugins/packages/registry-check', {
      method: 'POST',
      body: JSON.stringify({ registryUrl }),
    }),
  preview: (input: { source: string; registryUrl?: string }) =>
    api<{ ok: boolean; preview: PackageReviewPreview }>('/api/plugins/packages/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  install: (input: { previewId: string; allowHighRisk?: boolean }) =>
    api<{ ok: boolean; pluginId: string; version: string; state: string; scriptsExecuted: false }>('/api/plugins/packages/install', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};

export const claudeImportApi = {
  preview: (workspace: string) =>
    api<{ ok: boolean; scan: ClaudeScanPayload; importedAgents: Array<{ slug: string; name: string }> }>(
      `/api/claude-import/preview?workspace=${encodeURIComponent(workspace)}`,
    ),
  importAssets: (input: { workspace: string; agentSlugs?: string[]; commandSlugs?: string[] }) =>
    api<{
      ok: boolean;
      result: { agentsImported: string[]; commandsImported: string[]; sourceHashesUnchanged: boolean };
      scan: ClaudeScanPayload;
    }>('/api/claude-import/import', { method: 'POST', body: JSON.stringify(input) }),
  approveHook: (workspace: string, hookId: string) =>
    api<{ ok: boolean; note?: string; error?: string }>('/api/claude-import/hooks/approve', {
      method: 'POST',
      body: JSON.stringify({ workspace, hookId }),
    }),
  runHook: (workspace: string, hookId: string) =>
    api<{ ok: boolean; exitCode: number; stdout: string; stderr: string; sandboxLevel: string; error?: string }>(
      '/api/claude-import/hooks/run',
      {
        method: 'POST',
        body: JSON.stringify({ workspace, hookId }),
      },
    ),
};
