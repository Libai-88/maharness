// sandbox/settings-store.ts —— 宿主沙箱设置的磁盘持久化（原子写 + 损坏/非法值安全收敛）
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SandboxEnvMode, SandboxLevel } from './types';

export interface PersistedSandboxSettings {
  defaultLevel: SandboxLevel;
  envMode: SandboxEnvMode;
  maxJobMemoryBytes: number;
  maxActiveProcesses: number;
  backgroundSandboxEnabled: boolean;
  processSandboxEnabled: boolean;
}

export const DEFAULT_PERSISTED_SANDBOX_SETTINGS: PersistedSandboxSettings = {
  defaultLevel: 'L1',
  envMode: 'scrub-secrets',
  maxJobMemoryBytes: 2 * 1024 * 1024 * 1024,
  maxActiveProcesses: 64,
  backgroundSandboxEnabled: false,
  processSandboxEnabled: true,
};

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === 'number' ? n : Number.NaN;
  return Number.isFinite(v) && v >= min && v <= max ? Math.floor(v) : fallback;
}

/** 将未知 JSON 收敛为合法宿主沙箱设置；非法字段回退默认值（默认 L1 + scrub-secrets，安全方向收敛）。 */
export function convergeSandboxSettings(raw: unknown, base: PersistedSandboxSettings = DEFAULT_PERSISTED_SANDBOX_SETTINGS): PersistedSandboxSettings {
  const d = base;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...d };
  const o = raw as Record<string, unknown>;
  return {
    defaultLevel: o.defaultLevel === 'L0' || o.defaultLevel === 'L1' || o.defaultLevel === 'L2' ? o.defaultLevel : d.defaultLevel,
    envMode: o.envMode === 'scrub-secrets' || o.envMode === 'strict-allowlist' ? o.envMode : d.envMode,
    maxJobMemoryBytes: clampInt(o.maxJobMemoryBytes, 64 * 1024 * 1024, 64 * 1024 * 1024 * 1024, d.maxJobMemoryBytes),
    maxActiveProcesses: clampInt(o.maxActiveProcesses, 1, 512, d.maxActiveProcesses),
    backgroundSandboxEnabled: typeof o.backgroundSandboxEnabled === 'boolean' ? o.backgroundSandboxEnabled : d.backgroundSandboxEnabled,
    processSandboxEnabled: typeof o.processSandboxEnabled === 'boolean' ? o.processSandboxEnabled : d.processSandboxEnabled,
  };
}

/** 从磁盘读取设置；文件不存在或 JSON 损坏时回退默认安全配置，不抛异常阻断宿主启动。 */
export function loadSandboxSettings(filePath: string): PersistedSandboxSettings {
  try {
    return convergeSandboxSettings(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return convergeSandboxSettings(undefined);
  }
}

/** 先写临时文件再 rename 原子替换，防止进程中断写坏配置文件。 */
export function saveSandboxSettings(filePath: string, settings: PersistedSandboxSettings): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(convergeSandboxSettings(settings), null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}
