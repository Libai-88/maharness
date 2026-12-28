// server/usecases/local-engines.ts —— 本地外部引擎配置、运行快照与命令探测编排。
// 只依赖 server/contracts 与宿主服务解析；不直接 import core。
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import type {
  LocalEngineConfigWire,
  LocalEngineProbeResponse,
  LocalEngineStatusWire,
  LocalEnginesResponse,
  LocalEngineWire,
} from '../../contracts/api';
import type { Kernel } from '../../kernel';

export interface LocalEngineRuntimeSnapshotLike {
  engines: (LocalEngineConfigWire & {
    status?: Omit<LocalEngineStatusWire, 'enabled' | 'engineId'> & { engineId?: string; enabled?: boolean };
  })[];
  errors: string[];
  enabled: number;
  writable: number;
}

export interface LocalEngineServiceLike {
  snapshot?: () => LocalEngineRuntimeSnapshotLike;
  probe?: (id: string) => Promise<LocalEngineProbeResponse>;
}

export interface LocalEngineResponseResult<T> {
  status: number;
  body: T;
}

type MutableConfig = Kernel['config'] & {
  setPersistentBatch?: (entries: readonly (readonly [string, unknown])[], expectedRevision?: string) => boolean;
  getPersistedRevision?: () => string;
  getPersistentFailureCode?: () => string | undefined;
};

const ENGINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ENGINES = 32;

function boundedInt(value: unknown, label: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} 必须是数字`);
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function boundedCost(value: unknown, label: string): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} 必须是数字`);
  return Math.min(1000, Math.max(0, Math.round(value * 10000) / 10000));
}

function parseArgs(value: unknown, id: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`引擎 ${id} 的 args 必须是字符串数组`);
  if (value.length > 64) throw new Error(`引擎 ${id} 的 args 过多（上限 64）`);
  return value.map((arg, index) => {
    if (typeof arg !== 'string' || arg.includes('\0') || arg.length > 2000) {
      throw new Error(`引擎 ${id} 的第 ${index + 1} 个参数不合法`);
    }
    return arg;
  });
}

function requireEngineId(item: Record<string, unknown>, position: string, seen: Set<string>): string {
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (!id || id.length > 64 || !ENGINE_ID_PATTERN.test(id)) throw new Error(`${position}的 id 不合法（字母数字开头，可含 . _ -）`);
  if (seen.has(id)) throw new Error(`本地引擎 id 重复：${id}`);
  return id;
}

function requireEngineCommand(item: Record<string, unknown>, id: string): string {
  const command = typeof item.command === 'string' ? item.command.trim() : '';
  if (!command || command.length > 512 || /[\r\n\0]/.test(command)) throw new Error(`引擎 ${id} 的启动命令不合法`);
  return command;
}

function parseEngineProtocol(item: Record<string, unknown>, id: string): LocalEngineConfigWire['protocol'] {
  if (item.protocol !== undefined && item.protocol !== 'jsonl' && item.protocol !== 'acp') {
    throw new Error(`引擎 ${id} 的 protocol 仅支持 jsonl 或 acp`);
  }
  return item.protocol === 'acp' ? 'acp' : 'jsonl';
}

function parseEngineConfig(value: unknown, index: number, seen: Set<string>): LocalEngineConfigWire {
  const position = `第 ${index + 1} 项`;
  if (!value || typeof value !== 'object') throw new Error(`${position}必须是对象`);
  const item = value as Record<string, unknown>;
  const id = requireEngineId(item, position, seen);
  const command = requireEngineCommand(item, id);
  const protocol = parseEngineProtocol(item, id);
  const rawName = typeof item.displayName === 'string' ? item.displayName.trim() : '';
  seen.add(id);
  return {
    id,
    displayName: (rawName || id).slice(0, 80),
    enabled: item.enabled === true,
    allowWrite: item.allowWrite === true,
    protocol,
    command,
    args: parseArgs(item.args, id),
    timeoutMs: boundedInt(item.timeoutMs, `${id}.timeoutMs`, 120_000, 1_000, 600_000),
    maxConcurrency: boundedInt(item.maxConcurrency, `${id}.maxConcurrency`, 2, 1, 8),
    minIntervalMs: boundedInt(item.minIntervalMs, `${id}.minIntervalMs`, 500, 0, 60_000),
    rateLimitCooldownMs: boundedInt(item.rateLimitCooldownMs, `${id}.rateLimitCooldownMs`, 60_000, 0, 600_000),
    maxQueue: boundedInt(item.maxQueue, `${id}.maxQueue`, 8, 0, 64),
    sessionResume: item.sessionResume === true,
    maxRetries: boundedInt(item.maxRetries, `${id}.maxRetries`, 0, 0, 3),
    maxCostUsd: boundedCost(item.maxCostUsd, `${id}.maxCostUsd`),
  };
}

export function normalizeLocalEngineInputs(raw: unknown): LocalEngineConfigWire[] {
  if (!Array.isArray(raw)) throw new Error('engines 必须是数组');
  if (raw.length > MAX_ENGINES) throw new Error(`本地引擎最多配置 ${MAX_ENGINES} 个`);
  const seen = new Set<string>();
  return raw.map((value, index) => parseEngineConfig(value, index, seen));
}

export function readLocalEnginesRevision(kernel: Kernel): string {
  return (kernel.config as MutableConfig).getPersistedRevision?.() ?? 'unversioned';
}

function resolveLocalEngineService(kernel: Kernel): LocalEngineServiceLike | undefined {
  return kernel.plugins.resolveService('service:local-engines') as LocalEngineServiceLike | undefined;
}

function toWireEngine(engine: LocalEngineRuntimeSnapshotLike['engines'][number]): LocalEngineWire {
  const status = engine.status
    ? {
        ...engine.status,
        engineId: engine.status.engineId ?? engine.id,
        enabled: engine.status.enabled ?? engine.enabled,
      }
    : undefined;
  return {
    id: engine.id,
    displayName: engine.displayName,
    enabled: engine.enabled,
    allowWrite: engine.allowWrite,
    protocol: engine.protocol ?? 'jsonl',
    command: engine.command,
    args: [...engine.args],
    timeoutMs: engine.timeoutMs,
    maxConcurrency: engine.maxConcurrency,
    minIntervalMs: engine.minIntervalMs,
    rateLimitCooldownMs: engine.rateLimitCooldownMs,
    maxQueue: engine.maxQueue,
    sessionResume: engine.sessionResume,
    maxRetries: engine.maxRetries ?? 0,
    maxCostUsd: engine.maxCostUsd ?? 0,
    ...(status ? { status } : {}),
  };
}

function fallbackSnapshot(kernel: Kernel): LocalEngineRuntimeSnapshotLike {
  try {
    const engines = normalizeLocalEngineInputs(kernel.config.get<unknown>('externalAgents', []));
    return {
      engines,
      errors: [],
      enabled: engines.filter((engine) => engine.enabled).length,
      writable: engines.filter((engine) => engine.enabled && engine.allowWrite).length,
    };
  } catch {
    return { engines: [], errors: ['本地引擎配置无法解析，请修正后重新保存'], enabled: 0, writable: 0 };
  }
}

export function listLocalEngines(kernel: Kernel): LocalEnginesResponse {
  const service = resolveLocalEngineService(kernel);
  const snapshot = service?.snapshot?.() ?? fallbackSnapshot(kernel);
  return {
    revision: readLocalEnginesRevision(kernel),
    engines: snapshot.engines.map(toWireEngine),
    errors: [...snapshot.errors],
    enabled: snapshot.enabled,
    writable: snapshot.writable,
  };
}

export function saveLocalEngines(
  kernel: Kernel,
  body: unknown,
): LocalEngineResponseResult<{ ok: true; revision: string } | { error: string; revision?: string }> {
  try {
    const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const revision = typeof record.revision === 'string' ? record.revision : undefined;
    const config = kernel.config as MutableConfig;
    const currentRevision = config.getPersistedRevision?.();
    if (currentRevision !== undefined && revision !== undefined && revision !== currentRevision) {
      return { status: 409, body: { error: '配置已被其他写入者修改，请重新读取后再保存', revision: currentRevision } };
    }
    const engines = normalizeLocalEngineInputs(record.engines);
    let saved = true;
    if (typeof config.setPersistentBatch === 'function') saved = config.setPersistentBatch([['externalAgents', engines]], revision);
    else config.setPersistent('externalAgents', engines);
    if (!saved) {
      const code = config.getPersistentFailureCode?.();
      const latest = config.getPersistedRevision?.();
      if (code === 'concurrent_write') {
        return { status: 409, body: { error: '配置已被其他写入者修改，请重新读取后再保存', ...(latest ? { revision: latest } : {}) } };
      }
      return { status: 503, body: { error: '本地引擎配置未提交，原配置保持不变' } };
    }
    return { status: 200, body: { ok: true, revision: config.getPersistedRevision?.() ?? 'unversioned' } };
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

function candidatePaths(base: string): string[] {
  if (process.platform !== 'win32' || extname(base)) return [base];
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  return [base, ...extensions.flatMap((ext) => [`${base}${ext.toLowerCase()}`, `${base}${ext.toUpperCase()}`])];
}

function isExecutableCandidate(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform !== 'win32') accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveExecutable(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes('\0')) return undefined;
  const direct = trimmed.includes('/') || trimmed.includes('\\') || isAbsolute(trimmed);
  const bases = direct
    ? [trimmed]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, trimmed));
  for (const base of bases) {
    for (const candidate of candidatePaths(base)) {
      if (isExecutableCandidate(candidate)) return candidate;
    }
  }
  return undefined;
}

function fallbackProbe(kernel: Kernel, id: string): LocalEngineProbeResponse {
  const checkedAt = Date.now();
  const snapshot = fallbackSnapshot(kernel);
  const engine = snapshot.engines.find((item) => item.id === id);
  if (!engine) {
    return { ok: false, engineId: id, command: '', error: '未找到本地引擎配置', durationMs: 0, checkedAt };
  }
  const resolvedPath = resolveExecutable(engine.command);
  return {
    ok: resolvedPath !== undefined,
    engineId: id,
    command: engine.command,
    ...(resolvedPath ? { resolvedPath } : { error: `找不到可执行文件：${engine.command}` }),
    durationMs: 0,
    checkedAt,
  };
}

export async function probeLocalEngine(
  kernel: Kernel,
  body: unknown,
): Promise<LocalEngineResponseResult<LocalEngineProbeResponse | { error: string }>> {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) return { status: 400, body: { error: '缺少引擎 id' } };
  try {
    const service = resolveLocalEngineService(kernel);
    const result = service?.probe ? await service.probe(id) : fallbackProbe(kernel, id);
    return { status: 200, body: result };
  } catch (error) {
    return { status: 500, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}
