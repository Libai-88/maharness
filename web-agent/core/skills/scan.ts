/**
 * core/skills/scan.ts —— 技能目录扫描（从 index.ts 拆出）
 *
 * 只负责“发现 + 解析 + 5s 缓存”，不关心路由/注入/台账。
 * 拆出的直接原因：按工作区扫描后 scan 变长，挤爆了单函数行数预算。
 */
import { existsSync, readdirSync, realpathSync, type Dirent } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SkillInfo } from './index';

export type SkillSource = 'builtin' | 'pack' | 'user' | 'project';

export interface SkillEntry extends SkillInfo {
  dir: string;
  packRoot?: string;
}

export interface SkillIndexValue {
  entry: SkillEntry;
  shadows: SkillSource[];
}

export interface SkillScanResult {
  at: number;
  root: string;
  entries: SkillEntry[];
  index: Map<string, SkillIndexValue>;
}

/** 技能包根扫描：支持 vendor/<pack>/<skill>/ 与 vendor/<pack>/skills/<skill>/ 两种上游布局；
 *  vendor/<pack>/SKILL.md（整包即一个技能）→ 以 pack 自身为技能目录、其父目录为资源根。 */
export function packRoots(vendorRoot: string): { packRoot: string; skillParent: string; selfAsSkill?: string }[] {
  if (!existsSync(vendorRoot)) return [];
  const out: { packRoot: string; skillParent: string; selfAsSkill?: string }[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(vendorRoot, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const packRoot = join(vendorRoot, e.name);
    if (existsSync(join(packRoot, 'SKILL.md'))) {
      out.push({ packRoot: dirname(packRoot), skillParent: packRoot, selfAsSkill: e.name });
      continue;
    }
    const nested = join(packRoot, 'skills');
    out.push({ packRoot, skillParent: packRoot });
    if (existsSync(nested)) out.push({ packRoot, skillParent: nested });
  }
  return out;
}

export interface SkillScannerOptions {
  userSkillsDir: string;
  vendorDir: string;
  builtinDir: string;
  projectDirs: string[];
  /** 未显式传 workspace 时的默认根（通常是 sandboxRoot 配置）。 */
  defaultRoot: () => string;
  /** 扫描缓存有效期（毫秒）。 */
  ttl: number;
  /** 扫描缓存最多保留多少个工作区（LRU，避免长驻进程按工作区无限增长）。 */
  maxEntries?: number;
  /** frontmatter 解析留在 index.ts（core-sdk 进口不扩散），扫描器只负责找目录。 */
  readEntry: (dir: string, name: string, source: SkillSource, packRoot?: string) => SkillEntry | null;
}

export interface SkillScanner {
  scan: (workspace?: string) => SkillScanResult;
  clear: () => void;
}

interface SkillParent {
  dir: string;
  source: SkillSource;
  packRoot?: string;
  selfName?: string;
}

function buildParents(projectRoot: string, opts: SkillScannerOptions): SkillParent[] {
  const parents: SkillParent[] = [];
  for (const rel of opts.projectDirs) parents.push({ dir: join(resolve(projectRoot), rel), source: 'project' });
  parents.push({ dir: opts.userSkillsDir, source: 'user' });
  for (const { packRoot, skillParent, selfAsSkill } of packRoots(opts.vendorDir)) {
    parents.push({ dir: skillParent, source: 'pack', packRoot, selfName: selfAsSkill });
  }
  parents.push({ dir: opts.builtinDir, source: 'builtin' });
  return parents;
}

function childNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** 去重键：真实路径 + 平台大小写语义；解析失败回退绝对路径。 */
function dedupeKey(path: string): string {
  let real = resolve(path);
  try {
    real = realpathSync.native(real);
  } catch {
    /* 目录不存在/无权限：按绝对路径去重 */
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function entriesInParent(parent: SkillParent, readEntry: SkillScannerOptions['readEntry']): SkillEntry[] {
  if (parent.selfName) {
    const entry = readEntry(parent.dir, parent.selfName, 'pack', parent.packRoot);
    return entry ? [entry] : [];
  }
  return childNames(parent.dir)
    .map((name) => readEntry(join(parent.dir, name), name, parent.source, parent.packRoot))
    .filter((entry): entry is SkillEntry => !!entry);
}

function addEntry(entries: SkillEntry[], index: Map<string, SkillIndexValue>, entry: SkillEntry) {
  entries.push(entry);
  const current = index.get(entry.name);
  if (!current) index.set(entry.name, { entry, shadows: [] });
  else current.shadows.push(entry.source);
}

function collectEntries(
  parents: SkillParent[],
  readEntry: SkillScannerOptions['readEntry'],
): { entries: SkillEntry[]; index: Map<string, SkillIndexValue> } {
  const index = new Map<string, SkillIndexValue>();
  const entries: SkillEntry[] = [];
  const seenParents = new Set<string>();
  const seenEntries = new Set<string>();
  for (const parent of parents) {
    const parentKey = dedupeKey(parent.dir);
    if (seenParents.has(parentKey)) continue;
    seenParents.add(parentKey);
    if (!existsSync(parent.dir)) continue;
    for (const entry of entriesInParent(parent, readEntry)) {
      const entryKey = dedupeKey(entry.dir);
      if (seenEntries.has(entryKey)) continue;
      seenEntries.add(entryKey);
      addEntry(entries, index, entry);
    }
  }
  return { entries, index };
}

export function createSkillScanner(opts: SkillScannerOptions): SkillScanner {
  const cache = new Map<string, SkillScanResult>();
  const maxEntries = Math.max(1, opts.maxEntries ?? 32);

  function scan(workspace?: string): SkillScanResult {
    const projectRoot = resolve(workspace ?? opts.defaultRoot());
    const cached = cache.get(projectRoot);
    if (cached && Date.now() - cached.at < opts.ttl) {
      // LRU：命中后移到队尾，淘汰最久未使用的工作区。
      cache.delete(projectRoot);
      cache.set(projectRoot, cached);
      return cached;
    }
    const { entries, index } = collectEntries(buildParents(projectRoot, opts), opts.readEntry);
    const result = { at: Date.now(), root: projectRoot, entries, index };
    cache.delete(projectRoot);
    cache.set(projectRoot, result);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return result;
  }

  return { scan, clear: () => cache.clear() };
}
