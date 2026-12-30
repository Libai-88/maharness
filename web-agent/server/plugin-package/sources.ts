/**
 * server/plugin-package/sources.ts —— 包来源解析与获取：npm registry（默认 npmmirror）、git 沙箱克隆、本地 .tgz
 * 不执行任何 npm 生命周期脚本；git 走 runSandboxedProcess（L1 优先 + 环境脱敏 + 禁 hooks）。
 */
import { readFileSync, statSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSandboxedProcess } from '../../sandbox/process-runner';

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmmirror.com';
export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org';
const MAX_TGZ_BYTES = 50 * 1024 * 1024;

export type PackageSourceKind = 'npm' | 'git' | 'tgz';

export interface ParsedPackageSource {
  kind: PackageSourceKind;
  spec: string;
  packageName?: string;
  versionRange?: string;
}

function assertSourceTextSafe(source: string): void {
  if (!source) throw new Error('请填写 npm 包名、本地 .tgz 路径或 git 仓库 URL');
  if (/[\0\r\n]/.test(source)) throw new Error('来源字符串包含非法控制字符');
  if (source.startsWith('-')) throw new Error('来源不得以 - 开头（防命令行参数注入）');
}

function classifyPathLikeSource(source: string): ParsedPackageSource | null {
  if (source.includes('/') || source.includes('\\')) {
    if (!source.startsWith('http') && !source.startsWith('git')) {
      try {
        if (statSync(resolve(source)).isDirectory()) return { kind: 'git', spec: resolve(source) };
      } catch {
        throw new Error(`本地路径不存在或不是 .tgz 文件: ${source}`);
      }
    }
  }
  return null;
}

function parseNpmPackageSpec(source: string): ParsedPackageSource {
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[^\s@]+)?$/i.test(source)) throw new Error(`非法 npm 包名或来源格式: ${source}`);
  const at = source.lastIndexOf('@');
  const nameEnd = at > (source.startsWith('@') ? 1 : 0) ? at : source.length;
  const packageName = source.slice(0, nameEnd);
  const versionRange = nameEnd < source.length ? source.slice(nameEnd + 1) : undefined;
  return { kind: 'npm', spec: source, packageName, ...(versionRange ? { versionRange } : {}) };
}

export function classifyPackageSource(raw: string): ParsedPackageSource {
  const source = raw.trim();
  assertSourceTextSafe(source);
  const lower = source.toLowerCase();
  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return { kind: 'tgz', spec: source };
  if (lower.startsWith('git+') || /^https?:\/\/.+\.git(\?.*)?$/i.test(source) || source.startsWith('git://')) {
    return { kind: 'git', spec: source.replace(/^git\+/, '') };
  }
  const local = classifyPathLikeSource(source);
  if (local) return local;
  return parseNpmPackageSpec(source);
}

function isAllowedNetProtocol(u: URL): boolean {
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
}

/** registry 仅允许 https 公网源；http 仅允许本机回环地址（用于本地 mock registry 测试与私有本机镜像）。 */
export function normalizeRegistryUrl(raw?: string): string {
  const value = (raw?.trim() || DEFAULT_NPM_REGISTRY).replace(/\/+$/, '');
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error(`非法 npm 镜像地址: ${value}`);
  }
  if (!isAllowedNetProtocol(u)) throw new Error('npm 镜像仅支持 https://（或本机测试回环 http://127.0.0.1）');
  if (u.username || u.password) throw new Error('npm 镜像地址不允许内嵌明文凭据');
  return u.toString().replace(/\/+$/, '');
}

export interface FetchedTarball {
  tgz: Buffer;
  version: string;
  integrity?: string;
  tarballUrl: string;
  metadata: { name: string; version: string; dependencies: string[]; scripts: Record<string, string>; maharness?: unknown };
}

interface NpmVersionMeta {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  maharness?: unknown;
  dist?: { tarball?: string; integrity?: string; shasum?: string };
}

interface NpmPackument {
  'dist-tags'?: Record<string, string>;
  versions?: Record<string, NpmVersionMeta>;
}

function resolveVersionMeta(pack: NpmPackument, versionRange?: string): NpmVersionMeta {
  const versions = pack.versions ?? {};
  const range = versionRange?.trim() || 'latest';
  const tagResolved = pack['dist-tags']?.[range] ?? range;
  const exact = versions[tagResolved];
  if (exact) return exact;
  // 支持宽松匹配 `^x.y.z` / `~x.y.z` 之外，其余按已发布版本列表找最大满足版本过于复杂：
  // 精确版本未命中时若请求非 range（如 latest/beta）已走 dist-tags，这里对常见 `x` / `*` 取 dist-tags.latest 并如实记录
  if (range === '*' || range === 'x') {
    const latestTag = pack['dist-tags']?.latest;
    if (latestTag && versions[latestTag]) return versions[latestTag];
  }
  throw new Error(`registry 中未找到匹配版本: ${range}`);
}

function readBufferWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.ok) throw new Error(`HTTP ${res.status} 下载失败`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new Error(`包体积 ${declared} 超过 ${maxBytes} 上限`);
  return res.arrayBuffer().then((ab) => {
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) throw new Error(`包体积超过 ${maxBytes} 上限`);
    return buf;
  });
}

export async function fetchNpmTarball(
  source: { packageName: string; versionRange?: string },
  registryUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedTarball> {
  const registry = normalizeRegistryUrl(registryUrl);
  const encodedName = encodeURIComponent(source.packageName).replace(/^%40/, '@');
  const metaUrl = `${registry}/${encodedName}`;
  const metaRes = await fetchImpl(metaUrl, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
  if (!metaRes.ok) throw new Error(`拉取包元数据失败（${registry}）：HTTP ${metaRes.status}`);
  const pack = (await metaRes.json()) as NpmPackument;
  const ver = resolveVersionMeta(pack, source.versionRange);
  const tarballUrl = ver.dist?.tarball;
  if (!tarballUrl) throw new Error('包版本元数据缺少 dist.tarball 地址');
  const tarHost = new URL(tarballUrl);
  if (
    tarHost.protocol !== 'https:' &&
    !(tarHost.protocol === 'http:' && (tarHost.hostname === '127.0.0.1' || tarHost.hostname === 'localhost'))
  ) {
    throw new Error(`registry 返回非安全 tarball 地址: ${tarHost.protocol}`);
  }
  const tarRes = await fetchImpl(tarballUrl, { signal: AbortSignal.timeout(60_000), redirect: 'follow' });
  const tgz = await readBufferWithLimit(tarRes, MAX_TGZ_BYTES);
  return {
    tgz,
    version: ver.version,
    ...(ver.dist?.integrity ? { integrity: ver.dist.integrity } : {}),
    tarballUrl,
    metadata: {
      name: ver.name,
      version: ver.version,
      dependencies: Object.keys(ver.dependencies ?? {}),
      scripts: ver.scripts ?? {},
      ...(ver.maharness !== undefined ? { maharness: ver.maharness } : {}),
    },
  };
}

export function fetchLocalTgz(filePath: string): FetchedTarball {
  const abs = resolve(filePath);
  const st = statSync(abs);
  if (!st.isFile() || st.size > MAX_TGZ_BYTES) throw new Error('本地 .tgz 不存在或超过 50MB 上限');
  const tgz = readFileSync(abs);
  return {
    tgz,
    version: 'local',
    tarballUrl: abs,
    metadata: { name: 'local-tgz', version: 'local', dependencies: [], scripts: {} },
  };
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [
    'PATH',
    'SystemRoot',
    'windir',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'HOME',
    'COMSPEC',
    'PATHEXT',
    'LOCALAPPDATA',
  ]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return env;
}

/** 沙箱内 git clone --depth 1 到指定 staging 目录；禁 hooks、禁递归子模块脚本。 */
export async function cloneGitToDir(gitUrl: string, destDir: string, timeoutMs = 90_000): Promise<void> {
  if (/\s/.test(gitUrl) || gitUrl.startsWith('-')) throw new Error('git URL 包含空白或非法前缀');
  const u = gitUrl.startsWith('git://') ? `https://${gitUrl.slice(6)}` : gitUrl;
  const protocol = u.includes('://') ? new URL(u).protocol : 'file:';
  if (protocol !== 'https:' && protocol !== 'file:') throw new Error(`git URL 仅支持 https://（或本机离线测试路径）: ${protocol}`);
  const emptyHooks = join(destDir, '..', '.empty-git-hooks');
  mkdirSync(emptyHooks, { recursive: true });
  const parent = join(destDir, '..');
  mkdirSync(parent, { recursive: true });
  const res = await runSandboxedProcess({
    command: 'git',
    argv: ['-c', `core.hooksPath=${emptyHooks}`, 'clone', '--depth', '1', '--no-recurse-submodules', '--', u, destDir],
    cwd: parent,
    timeoutMs,
    level: 'L1',
    envMode: 'scrub-secrets',
    legacyEnv: gitEnv,
    maxStdoutChars: 16_000,
    maxStderrChars: 16_000,
  });
  if (res.code !== 0) throw new Error(`git clone 失败（code=${res.code}）：${(res.stderr || res.stdout).slice(0, 400)}`);
}
