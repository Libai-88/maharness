import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'data', 'dist', 'build', '.next', 'coverage', '.cache']);
const TEXT_EXTS = new Set([
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.html',
  '.css',
  '.csv',
  '.log',
  '.ini',
  '.toml',
  '.xml',
]);
const MAX_FILES = 300;
const MAX_BYTES = 512 * 1024;
const MAX_DEPTH = 5;

export interface WorkspaceSearchMatch {
  path: string;
  snippet: string;
}

function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith('.env') || lower.includes('secret') || lower === '.npmrc' || lower === '.netrc') return true;
  return ['.pem', '.key', '.p12', '.pfx', '.db', '.sqlite'].includes(extname(lower));
}

function snippetOf(content: string, query: string): string | undefined {
  const index = content.toLowerCase().indexOf(query);
  if (index < 0) return undefined;
  const lineStart = content.lastIndexOf('\n', index) + 1;
  const lineEnd = content.indexOf('\n', index);
  const line = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd).trim();
  return line.slice(0, 200);
}

interface FsEntry {
  name: string;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

function skippedEntry(entry: FsEntry): boolean {
  return isSensitiveName(entry.name) || entry.isSymbolicLink();
}

function searchableFile(entry: FsEntry): boolean {
  return entry.isFile() && TEXT_EXTS.has(extname(entry.name).toLowerCase());
}

function pushSubdir(stack: { dir: string; depth: number }[], entry: FsEntry, full: string, depth: number): void {
  if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && depth < MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 });
}

/** 有界只读工作区搜索：跳过依赖/数据/密钥路径与符号链接，限制文件数、深度与大小。 */
export function searchWorkspaceFiles(root: string, rawQuery: string, limit = 10): WorkspaceSearchMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const matches: WorkspaceSearchMatch[] = [];
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (stack.length && matches.length < limit && visited < MAX_FILES) {
    const current = stack.pop()!;
    let entries: FsEntry[];
    try {
      entries = readdirSync(current.dir, { withFileTypes: true }) as unknown as FsEntry[];
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (matches.length >= limit || visited >= MAX_FILES) break;
      if (skippedEntry(entry)) continue;
      const full = join(current.dir, entry.name);
      pushSubdir(stack, entry, full, current.depth);
      if (!searchableFile(entry)) continue;
      visited += 1;
      const rel = relative(root, full).replace(/\\/g, '/');
      const hit = matchFile(full, rel, query);
      if (hit) matches.push(hit);
    }
  }
  return matches;
}

function matchFile(full: string, rel: string, query: string): WorkspaceSearchMatch | undefined {
  try {
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    if (rel.toLowerCase().includes(query)) return { path: rel, snippet: '(文件名匹配)' };
    const content = readFileSync(full, 'utf8');
    const snippet = snippetOf(content, query);
    return snippet ? { path: rel, snippet } : undefined;
  } catch {
    return undefined;
  }
}
