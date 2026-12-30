import { clearSessionGrants, decideEscalation, listEscalations, listSessionGrants, submitEscalation } from './grants';
import { verifyHelperBinary } from './sandboxed-executor';
import { getSandboxRuntimeSnapshot, terminateAllSandboxes } from './runtime-registry';
import { convergeSandboxSettings, type PersistedSandboxSettings, loadSandboxSettings, saveSandboxSettings } from './settings-store';
import type { DeniedResource } from './types';

export interface SandboxHostSettings extends PersistedSandboxSettings {}

const KEY = Symbol.for('maharness.osSandbox.hostSettings');
const DEFAULTS: SandboxHostSettings = { ...convergeSandboxSettings(undefined) };

let persistenceFile: string | null = null;

export function getSandboxHostSettings(): SandboxHostSettings {
  const g = globalThis as typeof globalThis & { [KEY]?: SandboxHostSettings };
  if (!g[KEY]) g[KEY] = { ...DEFAULTS };
  return g[KEY]!;
}

function persistCurrentSettings(): void {
  if (persistenceFile) {
    try {
      saveSandboxSettings(persistenceFile, getSandboxHostSettings());
    } catch {
      /* 持久化写失败不阻断内存配置生效，重启回安全默认 */
    }
  }
}

/** 绑定宿主设置持久化文件并立即加载；传 null 解除绑定并恢复默认安全配置（供测试隔离）。 */
export function configureSandboxSettingsPersistence(filePath: string | null): SandboxHostSettings {
  persistenceFile = filePath;
  const cur = getSandboxHostSettings();
  const loaded = filePath ? loadSandboxSettings(filePath) : convergeSandboxSettings(undefined);
  Object.assign(cur, loaded);
  return { ...cur };
}

export function updateSandboxHostSettings(patch: Partial<SandboxHostSettings>): SandboxHostSettings {
  const cur = getSandboxHostSettings();
  const next = convergeSandboxSettings({ ...cur, ...patch }, cur);
  Object.assign(cur, next);
  persistCurrentSettings();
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
