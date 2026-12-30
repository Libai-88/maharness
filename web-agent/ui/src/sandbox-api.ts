// ui/src/sandbox-api.ts —— 执行沙箱（OS 原生隔离）设置卡片 API 客户端。
import { api } from './http';

export interface SandboxEscalationView {
  id: string;
  sessionKey: string;
  deniedResource: { kind: 'path' | 'network' | 'process' | string; value: string; operation: string };
  reason?: string;
  status: 'pending' | 'approved' | 'rejected' | string;
  createdAt: number;
}

export interface SandboxStatusView {
  ok?: boolean;
  platform?: string;
  settings?: {
    defaultLevel: 'L0' | 'L1' | 'L2';
    envMode: 'scrub-secrets' | 'strict-allowlist' | string;
    maxJobMemoryBytes?: number;
    maxActiveProcesses?: number;
    backgroundSandboxEnabled?: boolean;
    processSandboxEnabled?: boolean;
  };
  capabilities?: {
    l1Available: boolean;
    l2Available: boolean;
    helperSha256?: string;
    helperError?: string;
    networkEnforcement: string;
    networkHardIsolation: boolean;
  };
  activeCount?: number;
  totalRssBytes?: number;
  active?: { id: string; pid?: number; level: string; command: string; rssBytes?: number }[];
  stats?: { totalStarted: number; totalDenied: number; byKind: { path: number; network: number; process: number } };
  pendingEscalations?: SandboxEscalationView[];
}

export const sandboxApi = {
  status: () => api<SandboxStatusView>('/api/sandbox/status'),
  configure: (
    patch: Partial<
      Pick<
        NonNullable<SandboxStatusView['settings']>,
        'defaultLevel' | 'envMode' | 'maxJobMemoryBytes' | 'maxActiveProcesses' | 'backgroundSandboxEnabled' | 'processSandboxEnabled'
      >
    >,
  ) =>
    api<{ ok: boolean; settings: NonNullable<SandboxStatusView['settings']> }>('/api/sandbox/config', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  terminateAll: () => api<{ ok: boolean; terminated: number }>('/api/sandbox/terminate-all', { method: 'POST' }),
  decideEscalation: (id: string, approved: boolean) =>
    api<{ ok: boolean; escalation: SandboxEscalationView }>(`/api/sandbox/escalations/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ approved }),
    }),
};
