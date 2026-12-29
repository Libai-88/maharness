import { execFileSync } from 'node:child_process';
import type { SandboxBlockStats, SandboxLevel } from './types';

export interface TrackedSandbox {
  id: string;
  pid?: number;
  level: SandboxLevel;
  command: string;
  startedAt: number;
  kill: () => void;
}

const KEY = Symbol.for('maharness.osSandbox.registry');

interface RegistryState {
  active: Map<string, TrackedSandbox>;
  stats: SandboxBlockStats;
}

function state(): RegistryState {
  const g = globalThis as typeof globalThis & { [KEY]?: RegistryState };
  if (!g[KEY]) {
    g[KEY] = {
      active: new Map(),
      stats: { totalStarted: 0, totalDenied: 0, byKind: { path: 0, network: 0, process: 0 } },
    };
  }
  return g[KEY]!;
}

export function registerSandbox(entry: TrackedSandbox): void {
  const s = state();
  s.active.set(entry.id, entry);
  s.stats.totalStarted += 1;
}

export function unregisterSandbox(id: string): void {
  state().active.delete(id);
}

export function recordSandboxBlock(kind: 'path' | 'network' | 'process', count = 1): void {
  const stats = state().stats;
  stats.totalDenied += count;
  stats.byKind[kind] += count;
}

function processRss(pid: number | undefined): number | undefined {
  if (!pid || process.platform !== 'win32') return undefined;
  try {
    // tasklist CSV 第 5 列为内存占用（如 "12,345 K"），不依赖 PowerShell 冷启动。
    const raw = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw || raw.startsWith('INFO:')) return undefined;
    const lastField = raw.split('","').pop()?.replace(/["K,\s]/g, '') ?? '';
    const kb = Number.parseInt(lastField, 10);
    return Number.isFinite(kb) ? kb * 1024 : undefined;
  } catch {
    return undefined;
  }
}

export function getSandboxRuntimeSnapshot(): {
  stats: SandboxBlockStats;
  activeCount: number;
  totalRssBytes: number;
  active: { id: string; pid?: number; level: SandboxLevel; command: string; startedAt: number; rssBytes?: number }[];
} {
  const s = state();
  const active = [...s.active.values()].map((item) => {
    const rss = item.pid ? processRss(item.pid) : undefined;
    return { id: item.id, pid: item.pid, level: item.level, command: item.command, startedAt: item.startedAt, rssBytes: rss };
  });
  return {
    stats: { ...s.stats, byKind: { ...s.stats.byKind } },
    activeCount: active.length,
    totalRssBytes: active.reduce((sum, a) => sum + (a.rssBytes ?? 0), 0),
    active,
  };
}

/** 一键全部终止：杀掉各 helper 进程，由 KILL_ON_JOB_CLOSE 连带回收整个沙箱进程树。 */
export function terminateAllSandboxes(): { terminated: number } {
  const s = state();
  const list = [...s.active.values()];
  for (const item of list) {
    try {
      item.kill();
    } catch {
      /* 已退出 */
    }
  }
  return { terminated: list.length };
}
