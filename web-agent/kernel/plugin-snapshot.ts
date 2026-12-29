/**
 * kernel/plugin-snapshot.ts —— 插件模块图的版本化加载
 *
 * ESM 模块缓存以 URL 为键：内容聚合哈希镜像到 `<snapRoot>/<name>@<hash>/`（运行时传入
 * `<dataDir>/plugin-snapshots`，脱离源码树）。内容一变即换目录名，整张模块图按内容重建。
 * 快照不在源同级时：快照根写入 `package.json`（`type: module`）保持 ESM 模块单例（防止 CJS 副本隔离 AsyncLocalStorage）；
 * 跨出插件边界的相对 import 重算为指向源目标文件的相对路径；跨边界的 `new URL(rel, import.meta.url)` 解析为源位置绝对 URL。
 */
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  cpSync,
  renameSync,
  rmSync,
  statSync,
  existsSync,
  symlinkSync,
  lstatSync,
  unlinkSync,
  realpathSync,
  type Dirent,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '.json'];
/** 不进快照、也不进内容哈希的目录名（tests 副本只会在 glob 下用旧实现漂移，缺陷 B14） */
const SKIP_DIR = new Set(['node_modules', '.git', 'data', 'dist', 'coverage', 'tests']);
/** 快照目录名后缀 <name>@<10位hex>：兼容识别与清理历史同级快照 */
export const SNAPSHOT_SUFFIX = /@[0-9a-f]{10}$/;
/** 快照体积上限：超过则不落快照，退回入口级热重载并告警（不静默） */
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 6;

export interface Snapshot {
  /** 目录内容聚合哈希 */
  hash: string;
  /** 实际加载目录（快照目录；skipped 时为原目录） */
  dir: string;
  /** 是否因体积超限放弃快照 */
  skipped: boolean;
}

function walkFiles(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > MAX_DEPTH) return out;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP_DIR.has(e.name) || SNAPSHOT_SUFFIX.test(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, depth + 1, out);
    else out.push(full);
  }
  return out;
}

export function fileDigest(file: string): string {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
  } catch {
    return '';
  }
}

export function dirDigest(dir: string): string {
  const h = createHash('sha256');
  const files = walkFiles(dir)
    .filter((f) => SOURCE_EXT.test(f))
    .sort();
  for (const f of files) {
    h.update(relative(dir, f).replace(/\\/g, '/'));
    try {
      h.update(readFileSync(f));
    } catch {
      /* 读不到的文件不参与版本 */
    }
  }
  return files.length ? h.digest('hex').slice(0, 10) : '';
}

function totalBytes(dir: string): number {
  let total = 0;
  for (const f of walkFiles(dir)) {
    try {
      total += statSync(f).size;
    } catch {
      /* 忽略 */
    }
  }
  return total;
}

function resolveTargetFile(abs: string): string {
  const candidates = [abs, ...RESOLVE_EXTS.map((ext) => abs + ext), ...RESOLVE_EXTS.map((ext) => join(abs, `index${ext}`))];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* 尝试下一个候选扩展名 */
    }
  }
  return abs;
}

/** 把注释掩成空格保持字符下标不变，避免注释中的伪 import 被改写 */
function maskComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (m) => m.replace(/[^\r\n]/g, ' '));
}

function rewriteFile(snapFile: string, srcFile: string, pluginDir: string): void {
  const text = readFileSync(snapFile, 'utf-8');
  const masked = maskComments(text);
  const edits: Array<{ start: number; end: number; to: string }> = [];
  const re = /\b(?:from|import)\s*\(?\s*(['"])(\.[^'"]*)\1/g;
  const outside = (base: string) => {
    const rel = relative(pluginDir, base);
    return rel !== '' && (rel.startsWith('..') || isAbsolute(rel));
  };
  for (const m of masked.matchAll(re)) {
    const spec = m[2];
    if (!spec || !outside(resolve(dirname(srcFile), spec))) continue; // 插件内部引用走快照自身副本
    const start = (m.index ?? 0) + m[0].indexOf(spec);
    const relPath = relative(dirname(snapFile), resolveTargetFile(resolve(dirname(srcFile), spec))).replace(/\\/g, '/');
    const to = relPath.startsWith('.') ? relPath : `./${relPath}`;
    edits.push({ start, end: start + spec.length, to });
  }
  const urlRe = /\bnew\s+URL\(\s*(['"])(\.\.?\/[^'"]*)\1\s*,\s*import\.meta\.url\s*\)/g;
  for (const m of masked.matchAll(urlRe)) {
    const spec = m[2];
    if (!spec) continue;
    const base = resolve(dirname(srcFile), spec);
    if (!outside(base)) continue;
    const href = pathToFileURL(base).href;
    const to = spec.endsWith('/') && !href.endsWith('/') ? `${href}/` : href;
    const start = (m.index ?? 0) + m[0].indexOf(spec);
    edits.push({ start, end: start + spec.length, to });
  }
  edits.sort((a, b) => a.start - b.start);
  if (!edits.length) return;
  let out = '';
  let cursor = 0;
  for (const e of edits) {
    out += text.slice(cursor, e.start) + e.to;
    cursor = e.end;
  }
  writeFileSync(snapFile, out + text.slice(cursor), 'utf-8');
}

function rewriteExternalImports(snapDir: string, pluginDir: string): void {
  for (const file of walkFiles(snapDir)) {
    if (CODE_EXT.test(file)) rewriteFile(file, join(pluginDir, relative(snapDir, file)), pluginDir);
  }
}

function ensureModulesLink(snapRoot: string): void {
  mkdirSync(snapRoot, { recursive: true });
  const pkgFile = join(snapRoot, 'package.json');
  if (!existsSync(pkgFile)) writeFileSync(pkgFile, '{"type":"module"}\n', 'utf-8');
  let dir = dirname(fileURLToPath(import.meta.url));
  let target: string | undefined;
  for (;;) {
    const candidate = join(dir, 'node_modules');
    if (existsSync(candidate)) {
      target = candidate;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
  const link = join(snapRoot, 'node_modules');
  try {
    const st = lstatSync(link);
    if (!st.isSymbolicLink()) return;
    if (existsSync(link) && realpathSync(link) === realpathSync(target)) return;
    unlinkSync(link);
  } catch {
    /* 不存在则创建 */
  }
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/**
 * 生成（或复用）插件内容快照：默认同层（兼容直接调用），loader 默认传入跨实例共享的 CAS 缓存根
 * 使快照脱离源码目录且路径只随内容哈希变化（复用编译缓存）。非同级快照先写临时 staging 再原子 rename 发布，并发安全。
 */
export function materialize(pluginDir: string, hash: string, snapRoot = dirname(pluginDir)): Snapshot {
  const snapDir = join(snapRoot, `${basename(pluginDir)}@${hash}`);
  if (resolve(snapRoot) !== resolve(dirname(pluginDir))) ensureModulesLink(snapRoot);
  if (existsSync(snapDir)) return { hash, dir: snapDir, skipped: false };
  if (totalBytes(pluginDir) > MAX_BYTES) return { hash, dir: pluginDir, skipped: true };
  try {
    const external = resolve(snapRoot) !== resolve(dirname(pluginDir));
    mkdirSync(snapRoot, { recursive: true });
    const targetDir = external ? join(snapRoot, `.staging-${process.pid}-${randomBytes(4).toString('hex')}`) : snapDir;
    try {
      cpSync(pluginDir, targetDir, {
        recursive: true,
        filter: (src) => !SKIP_DIR.has(basename(src)) && !SNAPSHOT_SUFFIX.test(basename(src)),
      });
      if (external) {
        rewriteExternalImports(targetDir, pluginDir);
        try {
          renameSync(targetDir, snapDir);
        } catch {
          if (!existsSync(snapDir)) throw new Error('snapshot rename failed');
          rmSync(targetDir, { recursive: true, force: true });
        }
      }
    } catch (err) {
      if (external) rmSync(targetDir, { recursive: true, force: true });
      throw err;
    }
    return { hash, dir: snapDir, skipped: false };
  } catch {
    rmSync(snapDir, { recursive: true, force: true });
    return { hash, dir: pluginDir, skipped: true };
  }
}

function pruneInDir(parent: string, prefix: string, keep: Set<string>): void {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !SNAPSHOT_SUFFIX.test(name)) continue;
    const full = join(parent, name);
    try {
      if (!keep.has(resolve(full))) rmSync(full, { recursive: true, force: true });
    } catch {
      /* 其他实例占用中的快照跳过清理 */
    }
  }
}

/** 清理插件除 keep 外的历史快照；传 snapRoot 时同时回收新快照根与源码同级旧残留快照 */
export function pruneSnapshots(pluginDir: string, keep: string[] = [], snapRoot = dirname(pluginDir)): void {
  const keepSet = new Set(keep.map((p) => resolve(p)));
  const prefix = `${basename(pluginDir)}@`;
  pruneInDir(snapRoot, prefix, keepSet);
  if (resolve(snapRoot) !== resolve(dirname(pluginDir))) pruneInDir(dirname(pluginDir), prefix, keepSet);
}
