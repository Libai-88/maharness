/**
 * server/plugin-package/installer.ts —— 预检确认后的原子发布、热加载与 lock 记录（绝不执行包脚本）
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Kernel } from '../../kernel';
import { normalizeRegistryUrl } from './sources';
import { computeTreeSha256 } from './tarball';
import type { PackageReviewMeta } from './staging-review';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export interface PluginPackageLockEntry {
  pluginId: string;
  version: string;
  sourceKind: 'npm' | 'git' | 'tgz';
  sourceSpec: string;
  registryUrl?: string;
  integrity: string;
  tarballSha256: string;
  pluginSha256: string;
  permissions: string[];
  installedAt: string;
}

export interface PackageInstallResult {
  ok: boolean;
  pluginId: string;
  version: string;
  state: string;
  dir: string;
  lockFile: string;
  scriptsExecuted: false;
}

export function readPackageLock(dataDir: string): Record<string, PluginPackageLockEntry> {
  const file = join(dataDir, 'plugin-packages-lock.json');
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { packages?: Record<string, PluginPackageLockEntry> };
    return parsed.packages ?? {};
  } catch {
    return {};
  }
}

function writePackageLock(dataDir: string, entry: PluginPackageLockEntry): string {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'plugin-packages-lock.json');
  const packages = { ...readPackageLock(dataDir), [entry.pluginId]: entry };
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, packages }, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
  return file;
}

function moveDir(src: string, dst: string): void {
  try {
    renameSync(src, dst);
  } catch {
    // 跨盘 EXDEV 回退复制后清理源
    cpSync(src, dst, { recursive: true });
    rmSync(src, { recursive: true, force: true });
  }
}

function replacePluginDir(sourceDir: string, targetDir: string, stagingDir: string): void {
  mkdirSync(resolve(targetDir, '..'), { recursive: true });
  const backupDir = join(stagingDir, 'previous-install-backup');
  const hadOld = existsSync(targetDir);
  if (hadOld) moveDir(targetDir, backupDir);
  try {
    moveDir(sourceDir, targetDir);
  } catch (err) {
    if (hadOld && existsSync(backupDir) && !existsSync(targetDir)) moveDir(backupDir, targetDir);
    throw err;
  }
  // 备份保留到激活成功后再随 stagingDir 一起清理，以支持激活失败回滚
}

async function activateInstalledPlugin(kernel: Kernel, pluginId: string, targetDir: string): Promise<string> {
  const existing = kernel.plugins.get(pluginId);
  if (existing) {
    await kernel.plugins.reload(pluginId, true);
    return kernel.plugins.get(pluginId)?.state ?? 'reloaded';
  }
  const inst = await kernel.plugins.register(targetDir);
  if (!inst) return 'registered';
  if (inst.manifest.enabled !== false && !inst.manifest.lazy && inst.state !== 'started') {
    await kernel.plugins.start(inst);
  }
  return kernel.plugins.get(pluginId)?.state ?? inst.state;
}

async function activateWithRollback(opts: { kernel: Kernel; pluginId: string }, targetDir: string, stagingDir: string): Promise<string> {
  try {
    return await activateInstalledPlugin(opts.kernel, opts.pluginId, targetDir);
  } catch (err) {
    // 激活失败原子回滚：清理失败实例并恢复被覆盖前的旧目录，避免半成品残留
    try {
      await opts.kernel.plugins.disable(opts.pluginId);
    } catch {
      /* 忽略 */
    }
    rmSync(targetDir, { recursive: true, force: true });
    const backup = join(stagingDir, 'previous-install-backup');
    if (existsSync(backup)) {
      moveDir(backup, targetDir);
      await opts.kernel.plugins.register(targetDir).catch(() => undefined);
    }
    throw new Error(`插件激活失败，已回滚旧版本目录：${err instanceof Error ? err.message : String(err)}`);
  }
}

function buildLockEntry(meta: PackageReviewMeta): PluginPackageLockEntry {
  return {
    pluginId: meta.pluginId,
    version: meta.version,
    sourceKind: meta.sourceKind,
    sourceSpec: meta.sourceSpec,
    ...(meta.registryUrl ? { registryUrl: meta.registryUrl } : {}),
    integrity: meta.integrity,
    tarballSha256: meta.tarballSha256,
    pluginSha256: meta.pluginSha256,
    permissions: meta.permissions,
    installedAt: new Date().toISOString(),
  };
}

export async function installPreviewedPackage(opts: {
  previewId: string;
  dataDir: string;
  userPluginsDir: string;
  kernel: Kernel;
  allowHighRisk?: boolean;
}): Promise<PackageInstallResult> {
  if (!UUID_RE.test(opts.previewId)) throw new Error('非法 previewId（仅接受 UUID）');
  const stagingDir = join(opts.dataDir, 'plugin-package-staging', opts.previewId);
  const metaFile = join(stagingDir, 'meta.json');
  if (!existsSync(metaFile)) throw new Error('预检记录不存在或已过期，请重新预检');
  const saved = JSON.parse(readFileSync(metaFile, 'utf8')) as { meta: PackageReviewMeta; unpackRoot: string };
  const { meta, unpackRoot } = saved;
  if (!SAFE_ID_RE.test(meta.pluginId)) throw new Error(`插件 id 非法: ${meta.pluginId}`);
  if (meta.blockingErrors.length) throw new Error(`预检存在阻断错误，禁止安装：${meta.blockingErrors.join('；')}`);
  const highRisk = meta.riskSeverity === 'critical' || meta.riskSeverity === 'high';
  if (highRisk && !opts.allowHighRisk)
    throw new Error('插件被风险扫描标记为 high/critical，需显式勾选「我已审阅并接受高风险权限」后才能安装');

  const pluginAbsDir = join(unpackRoot, meta.pluginDirRel === '.' ? '' : meta.pluginDirRel);
  const actualSha = computeTreeSha256(pluginAbsDir);
  if (actualSha !== meta.pluginSha256) throw new Error('staging 内容在预检后发生变化（哈希不一致），已拒绝安装以防篡改');

  mkdirSync(opts.userPluginsDir, { recursive: true });
  const targetDir = join(opts.userPluginsDir, meta.pluginId);
  // 若已有同 id 实例在运行，先走内核 disable 回收副作用，避免 Windows 文件句柄占用与重复注册
  const running = opts.kernel.plugins.get(meta.pluginId);
  if (running && running.state === 'started') {
    try {
      await opts.kernel.plugins.disable(meta.pluginId);
    } catch {
      /* 已停用或注册态无需处理 */
    }
  }
  replacePluginDir(pluginAbsDir, targetDir, stagingDir);
  const state = await activateWithRollback({ kernel: opts.kernel, pluginId: meta.pluginId }, targetDir, stagingDir);
  const lockFile = writePackageLock(opts.dataDir, buildLockEntry(meta));
  // 清理 staging 临时目录（含备份目录；安装产物已就位）
  rmSync(stagingDir, { recursive: true, force: true });
  return { ok: true, pluginId: meta.pluginId, version: meta.version, state, dir: targetDir, lockFile, scriptsExecuted: false };
}

export async function checkRegistryConnectivity(
  registryUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  registryUrl: string;
  latencyMs: number;
  error?: string;
}> {
  const normalized = normalizeRegistryUrl(registryUrl);
  const start = Date.now();
  try {
    // 请求最小包元数据探测镜像源可达性（无需鉴权、跨 npmjs / npmmirror 通用）
    const res = await fetchImpl(`${normalized}/is-number`, { signal: AbortSignal.timeout(10_000) });
    return { ok: res.ok, registryUrl: normalized, latencyMs: Date.now() - start, ...(res.ok ? {} : { error: `HTTP ${res.status}` }) };
  } catch (err) {
    return { ok: false, registryUrl: normalized, latencyMs: Date.now() - start, error: err instanceof Error ? err.message : String(err) };
  }
}
