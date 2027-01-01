/**
 * server/store/snapshot-index.ts —— 工作区快照的文件索引。
 *
 * 只负责「哪些文件可进入快照」：排除目录、敏感路径、符号链接、超大文件，
 * 并用 Git 的 ignore 规则优先筛选；不负责快照存储或回滚。
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeniedReadPath, isProtectedWritePath } from '../../kernel/sandbox';

export interface SnapshotEntry {
  path: string;
  size: number;
  hash: string;
  mtimeMs: number;
}

export interface SnapshotSkip {
  path: string;
  reason: 'too-large' | 'symlink' | 'sensitive' | 'protected' | 'limit' | 'changed-while-reading';
}

export interface SnapshotIndex {
  files: Map<string, SnapshotEntry>;
  skipped: SnapshotSkip[];
  /** 达到文件数/总字节上限，索引不完整。 */
  truncated: boolean;
}

export interface SnapshotIndexOptions {
  projectRoot?: string;
  maxFileBytes: number;
  maxFiles: number;
  maxBytes: number;
}

const MAX_SKIPS = 100;
const EXCLUDED_COMPONENTS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'build',
  'target',
  '.next',
  '.cache',
  'coverage',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.turbo',
]);

function under(root: string, candidate: string): boolean {
  const base = root.toLowerCase();
  const value = candidate.toLowerCase();
  return value === base || value.startsWith(base + sep);
}

function excluded(relPath: string): boolean {
  return relPath.split('/').some((part) => EXCLUDED_COMPONENTS.has(part));
}

function posixRelative(root: string, file: string): string {
  return relative(root, file).split(sep).join('/');
}

export function gitFiles(root: string): string[] | undefined {
  // 非 Git 工作区不启动子进程；.git 也可能是 worktree 的文件。
  if (!existsSync(join(root, '.git'))) return undefined;
  const result = spawnSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout)) return undefined;
  return result.stdout.toString('utf8').split('\0').filter(Boolean);
}

export function walkFiles(root: string): string[] {
  const output: string[] = [];
  const visit = (dir: string): void => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = posixRelative(root, abs);
      if (excluded(rel)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(abs);
      else if (entry.isFile()) output.push(rel);
    }
  };
  visit(root);
  return output;
}

function noteSkip(skipped: SnapshotSkip[], path: string, reason: SnapshotSkip['reason']): undefined {
  if (skipped.length < MAX_SKIPS) skipped.push({ path, reason });
  return;
}

export interface SnapshotCandidate {
  rel: string;
  abs: string;
  stat: import('node:fs').Stats;
}

/** 校验候选路径并返回可读取的文件；敏感/受保护/符号链接/超大文件在这里淘汰。 */
export function prepareCandidate(
  root: string,
  raw: string,
  options: SnapshotIndexOptions,
  skipped: SnapshotSkip[],
): SnapshotCandidate | undefined {
  const rel = raw.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!rel || rel.startsWith('../') || rel === '..' || excluded(rel)) return;
  const abs = resolve(root, ...rel.split('/'));
  if (!under(root, abs)) return;
  if (isDeniedReadPath(abs, root, options.projectRoot)) return noteSkip(skipped, rel, 'sensitive');
  if (isProtectedWritePath(abs, root, options.projectRoot)) return noteSkip(skipped, rel, 'protected');
  let stat: import('node:fs').Stats;
  try {
    stat = lstatSync(abs);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return noteSkip(skipped, rel, 'symlink');
  if (!stat.isFile()) return;
  if (stat.size > options.maxFileBytes) return noteSkip(skipped, rel, 'too-large');
  return { rel, abs, stat };
}

/** 读取并哈希一个文件；读中变化或链接逃逸时返回 undefined。 */
function readCandidate(root: string, item: SnapshotCandidate, skipped: SnapshotSkip[]): SnapshotEntry | undefined {
  try {
    const real = realpathSync.native(item.abs);
    if (!under(root, real)) return noteSkip(skipped, item.rel, 'symlink');
    const data = readFileSync(real);
    const after = statSync(real);
    if (after.size !== data.length || after.mtimeMs !== item.stat.mtimeMs) {
      return noteSkip(skipped, item.rel, 'changed-while-reading');
    }
    return {
      path: item.rel,
      size: data.length,
      hash: createHash('sha256').update(data).digest('hex'),
      mtimeMs: after.mtimeMs,
    };
  } catch {
    return noteSkip(skipped, item.rel, 'changed-while-reading');
  }
}

/** 建立一次只读索引；超出预算时返回 truncated，由调用方决定是否禁用快照。 */
export function indexWorkspace(rootInput: string, options: SnapshotIndexOptions): SnapshotIndex {
  const root = resolve(rootInput);
  let realRoot: string;
  try {
    realRoot = realpathSync.native(root);
  } catch {
    return { files: new Map(), skipped: [], truncated: false };
  }
  const files = new Map<string, SnapshotEntry>();
  const skipped: SnapshotSkip[] = [];
  let bytes = 0;
  let truncated = false;
  for (const raw of gitFiles(realRoot) ?? walkFiles(realRoot)) {
    const item = prepareCandidate(realRoot, raw, options, skipped);
    if (!item) continue;
    if (files.size >= options.maxFiles || bytes + item.stat.size > options.maxBytes) {
      truncated = true;
      break;
    }
    const entry = readCandidate(realRoot, item, skipped);
    if (!entry) continue;
    files.set(entry.path, entry);
    bytes += entry.size;
  }
  return { files, skipped, truncated };
}

/** 比较两份索引，返回路径级增删改；用于生成轮次摘要与回滚计划。 */
export function diffIndexes(
  before: ReadonlyMap<string, SnapshotEntry>,
  after: ReadonlyMap<string, SnapshotEntry>,
): { path: string; before?: SnapshotEntry; after?: SnapshotEntry }[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  const changes: { path: string; before?: SnapshotEntry; after?: SnapshotEntry }[] = [];
  for (const path of [...paths].sort()) {
    const left = before.get(path);
    const right = after.get(path);
    if (left?.hash === right?.hash) continue;
    changes.push({ path, before: left, after: right });
  }
  return changes;
}
