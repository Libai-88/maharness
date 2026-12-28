// server/usecases/lsp-servers.ts —— LSP 服务器配置读写（config.json codeIntel.lsp）、预设与真实握手测试编排。
// 握手由 core/code-intel 插件通过 service:lsp-admin 提供，本文件不直接 import core。
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import type {
  LspHandshakeResponse,
  LspPresetWire,
  LspServerConfigWire,
  LspServerDeleteResponse,
  LspServerSaveResponse,
  LspServersResponse,
} from '../../contracts/api';
import type { Kernel } from '../../kernel';

interface LspServerEntry {
  command: string;
  args?: string[];
  extensions: string[];
  initializationOptions?: Record<string, unknown>;
}

interface LspAdminServiceLike {
  presets?: LspPresetWire[];
  handshake?: (
    cfg: LspServerEntry,
    root: string,
  ) => Promise<{
    ok: boolean;
    checkedAt: number;
    durationMs: number;
    serverInfo?: { name?: string; version?: string };
    capabilities: string[];
    error?: string;
  }>;
}

type MutableConfig = Kernel['config'] & {
  setPersistentBatch?: (entries: readonly (readonly [string, unknown])[], expectedRevision?: string) => boolean;
  getPersistedRevision?: () => string;
  getPersistentFailureCode?: () => string | undefined;
};

type SaveResult<T> = { status: number; body: T };

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EXT_PATTERN = /^\.[A-Za-z0-9_+-]+$/;
const MAX_SERVERS = 24;
const MAX_ARGS = 64;
const MAX_EXTENSIONS = 32;

function normalizeServer(raw: unknown, index: number, seen: Set<string>): LspServerConfigWire {
  const position = `第 ${index + 1} 个 language server`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${position}必须是对象`);
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name || name.length > 32 || !NAME_PATTERN.test(name))
    throw new Error(`${position}的 name 不合法（字母数字开头，可含 . _ -，≤32 字符）`);
  if (seen.has(name)) throw new Error(`language server 名称重复：${name}`);
  seen.add(name);
  const command = typeof item.command === 'string' ? item.command.trim() : '';
  if (!command || command.length > 512 || /[\r\n\0]/.test(command)) throw new Error(`language server ${name} 的 command 不合法`);
  const args = normalizeArgs(item.args, name);
  const extensions = normalizeExtensions(item.extensions, name);
  const options = normalizeOptions(item.initializationOptions, name);
  return { name, command, args, extensions, ...(options ? { initializationOptions: options } : {}) };
}

function normalizeArgs(raw: unknown, name: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ARGS)
    throw new Error(`language server ${name} 的 args 必须是不超过 ${MAX_ARGS} 项的字符串数组`);
  return raw.map((arg, index) => {
    if (typeof arg !== 'string' || arg.length > 2000 || /[\r\n\0]/.test(arg))
      throw new Error(`language server ${name} 的第 ${index + 1} 个参数不合法`);
    return arg;
  });
}

function normalizeExtensions(raw: unknown, name: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EXTENSIONS) {
    throw new Error(`language server ${name} 的 extensions 必须是 1-${MAX_EXTENSIONS} 项扩展名数组`);
  }
  const out: string[] = [];
  for (const value of raw) {
    const ext = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!EXT_PATTERN.test(ext)) throw new Error(`language server ${name} 的扩展名不合法：${String(value)}`);
    if (!out.includes(ext)) out.push(ext);
  }
  return out;
}

function normalizeOptions(raw: unknown, name: string): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`language server ${name} 的 initializationOptions 必须是对象`);
  if (JSON.stringify(raw).length > 8192) throw new Error(`language server ${name} 的 initializationOptions 过大（上限 8KB）`);
  return raw as Record<string, unknown>;
}

export function normalizeLspServers(raw: unknown): LspServerConfigWire[] {
  if (!Array.isArray(raw)) throw new Error('servers 必须是数组');
  if (raw.length > MAX_SERVERS) throw new Error(`最多配置 ${MAX_SERVERS} 个 language server`);
  const seen = new Set<string>();
  return raw.map((value, index) => normalizeServer(value, index, seen));
}

function recordToServers(value: unknown): { servers: LspServerConfigWire[]; errors: string[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { servers: [], errors: value === undefined ? [] : ['codeIntel.lsp 配置格式无效，请重新保存'] };
  }
  const raw = Object.entries(value as Record<string, unknown>).map(([name, entry]) => ({
    ...(entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {}),
    name,
  }));
  try {
    return { servers: normalizeLspServers(raw), errors: [] };
  } catch (error) {
    return { servers: [], errors: [error instanceof Error ? error.message : String(error)] };
  }
}

function serversToRecord(servers: LspServerConfigWire[]): Record<string, LspServerEntry> {
  const record: Record<string, LspServerEntry> = {};
  for (const server of servers) {
    const { name, ...rest } = server;
    record[name] = rest;
  }
  return record;
}

export function listLspServers(kernel: Kernel): LspServersResponse & { errors: string[] } {
  const { servers, errors } = recordToServers(kernel.config.get<unknown>('codeIntel.lsp', {}));
  const revision = (kernel.config as MutableConfig).getPersistedRevision?.() ?? 'unversioned';
  return { revision, servers, count: servers.length, errors };
}

export function saveLspServers(kernel: Kernel, body: unknown): SaveResult<LspServerSaveResponse | { error: string; revision?: string }> {
  try {
    const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const revision = typeof record.revision === 'string' ? record.revision : undefined;
    const config = kernel.config as MutableConfig;
    const currentRevision = config.getPersistedRevision?.();
    if (currentRevision !== undefined && revision !== undefined && revision !== currentRevision) {
      return { status: 409, body: { error: '配置已被其他写入者修改，请重新读取后再保存', revision: currentRevision } };
    }
    const servers = normalizeLspServers(record.servers);
    let saved = true;
    if (typeof config.setPersistentBatch === 'function')
      saved = config.setPersistentBatch([['codeIntel.lsp', serversToRecord(servers)]], revision);
    else config.setPersistent('codeIntel.lsp', serversToRecord(servers));
    if (!saved) {
      const code = config.getPersistentFailureCode?.();
      const latest = config.getPersistedRevision?.();
      if (code === 'concurrent_write') {
        return { status: 409, body: { error: '配置已被其他写入者修改，请重新读取后再保存', ...(latest ? { revision: latest } : {}) } };
      }
      return { status: 503, body: { error: 'LSP 服务器配置未提交，原配置保持不变' } };
    }
    return { status: 200, body: { ok: true, revision: config.getPersistedRevision?.() ?? 'unversioned' } };
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

export function deleteLspServer(
  kernel: Kernel,
  rawName: string,
  revision?: string,
): SaveResult<LspServerDeleteResponse | { error: string; revision?: string }> {
  const name = rawName.trim();
  const current = listLspServers(kernel);
  if (!current.servers.some((server) => server.name === name)) return { status: 404, body: { error: `未找到 language server：${name}` } };
  const next = current.servers.filter((server) => server.name !== name);
  const result = saveLspServers(kernel, { servers: next, ...(revision ? { revision } : {}) });
  if (result.status !== 200) return { status: result.status, body: result.body as { error: string; revision?: string } };
  return { status: 200, body: { ok: true, removed: name, revision: (result.body as LspServerSaveResponse).revision } };
}

export function listLspPresets(kernel: Kernel): { presets: LspPresetWire[] } {
  const service = kernel.plugins.resolveService('service:lsp-admin') as LspAdminServiceLike | undefined;
  return { presets: Array.isArray(service?.presets) ? service.presets : [] };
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

function findExecutable(command: string): string | undefined {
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
    for (const candidate of candidatePaths(base)) if (isExecutableCandidate(candidate)) return candidate;
  }
  return undefined;
}

function withoutName(server: LspServerConfigWire): LspServerEntry {
  const { command, extensions, initializationOptions } = server;
  return { command, args: server.args ?? [], extensions, ...(initializationOptions ? { initializationOptions } : {}) };
}

function resolveTestTarget(kernel: Kernel, body: unknown): { name: string; cfg: LspServerEntry } | { error: string } {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  if (record.server && typeof record.server === 'object') {
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'test';
    const parsed = normalizeServer({ ...(record.server as Record<string, unknown>), name }, 0, new Set());
    return { name, cfg: withoutName(parsed) };
  }
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) return { error: '需要提供已保存的 server name 或 server 配置对象' };
  const saved = listLspServers(kernel).servers.find((server) => server.name === name);
  if (!saved) return { error: `未找到已保存的 language server：${name}` };
  return { name, cfg: withoutName(saved) };
}

export async function testLspServer(kernel: Kernel, body: unknown): Promise<SaveResult<LspHandshakeResponse | { error: string }>> {
  const target = resolveTestTarget(kernel, body);
  if ('error' in target) return { status: 400, body: { error: target.error } };
  const checkedAt = Date.now();
  const base = { name: target.name, command: target.cfg.command };
  const service = kernel.plugins.resolveService('service:lsp-admin') as LspAdminServiceLike | undefined;
  if (typeof service?.handshake !== 'function') {
    return {
      status: 503,
      body: { ...base, ok: false, durationMs: 0, checkedAt, capabilities: [], error: '代码智能插件未加载，无法执行 LSP 握手测试' },
    };
  }
  const configuredRoot = kernel.config.get<string>('sandboxRoot', kernel.rootDir);
  const root = existsSync(configuredRoot) ? configuredRoot : kernel.rootDir;
  const resolvedPath = findExecutable(target.cfg.command);
  try {
    const report = await service.handshake(target.cfg, root);
    return { status: 200, body: { ...base, ...(resolvedPath ? { resolvedPath } : {}), ...report } };
  } catch (error) {
    return {
      status: 500,
      body: {
        ...base,
        ok: false,
        durationMs: Date.now() - checkedAt,
        checkedAt,
        capabilities: [],
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
