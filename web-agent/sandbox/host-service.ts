import { clearSessionGrants, decideEscalation, listEscalations, listSessionGrants, submitEscalation } from './grants';
import { verifyHelperBinary } from './sandboxed-executor';
import { getSandboxRuntimeSnapshot, terminateAllSandboxes } from './runtime-registry';
import type { DeniedResource, SandboxEnvMode, SandboxLevel } from './types';

export interface SandboxHostSettings {
  defaultLevel: SandboxLevel;
  envMode: SandboxEnvMode;
  maxJobMemoryBytes: number;
  maxActiveProcesses: number;
}

const KEY = Symbol.for('maharness.osSandbox.hostSettings');
const DEFAULTS: SandboxHostSettings = { defaultLevel: 'L1', envMode: 'scrub-secrets', maxJobMemoryBytes: 2 * 1024 * 1024 * 1024, maxActiveProcesses: 64 };

export function getSandboxHostSettings(): SandboxHostSettings {
  const g = globalThis as typeof globalThis & { [KEY]?: SandboxHostSettings };
  if (!g[KEY]) g[KEY] = { ...DEFAULTS };
  return g[KEY]!;
}

export function updateSandboxHostSettings(patch: Partial<SandboxHostSettings>): SandboxHostSettings {
  const cur = getSandboxHostSettings();
  if (patch.defaultLevel !== undefined && ['L0', 'L1', 'L2'].includes(patch.defaultLevel)) cur.defaultLevel = patch.defaultLevel;
  if (patch.envMode !== undefined && ['scrub-secrets', 'strict-allowlist'].includes(patch.envMode)) cur.envMode = patch.envMode;
  if (patch.maxJobMemoryBytes !== undefined && Number.isFinite(patch.maxJobMemoryBytes) && patch.maxJobMemoryBytes >= 64 * 1024 * 1024) {
    cur.maxJobMemoryBytes = Math.min(Math.floor(patch.maxJobMemoryBytes), 64 * 1024 * 1024 * 1024);
  }
  if (patch.maxActiveProcesses !== undefined && Number.isFinite(patch.maxActiveProcesses) && patch.maxActiveProcesses >= 1) {
    cur.maxActiveProcesses = Math.min(Math.floor(patch.maxActiveProcesses), 512);
  }
  return { ...cur };
}

export function getSandboxHostStatus() {
  const settings = getSandboxHostSettings();
  const helper = process.platform === 'win32' ? verifyHelperBinary() : { ok: false, path: '', error: '仅 Windows 支持 L1/L2 原生 OS 沙箱' };
  const runtime = getSandboxRuntimeSnapshot();
  return {
    ok: true,
    platform: process.platform,
    settings,
    capabilities: {
      l1Available: helper.ok,
      l2Available: helper.ok && process.platform === 'win32',
      helperSha256: 'sha256' in helper ? helper.sha256 : undefined,
      helperError: 'error' in helper ? helper.error : undefined,
      networkEnforcement: 'proxy-env',
      networkHardIsolation: false,
    },
    activeCount: runtime.activeCount,
    totalRssBytes: runtime.totalRssBytes,
    active: runtime.active,
    stats: runtime.stats,
    pendingEscalations: listEscalations().filter((e) => e.status === 'pending'),
    recentEscalations: listEscalations().slice(0, 20),
  };
}

export function requestSandboxEscalation(input: { sessionKey: string; deniedResource: DeniedResource; reason?: string }) {
  return submitEscalation(input);
}

export function decideSandboxEscalationRequest(id: string, approved: boolean) {
  return decideEscalation(id, approved);
}

export { listSessionGrants, clearSessionGrants, terminateAllSandboxes };
