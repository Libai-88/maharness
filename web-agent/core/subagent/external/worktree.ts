import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ExternalChangeFile, ExternalChangeStatus } from './change-types';
import { runGit, tryGit } from './git';
import { forbiddenExternalPath, hashFile, isPlainFile, safeExternalPath, sha256 } from './worktree-fs';

const MAX_DIFF_CHARS = 200_000;
const MAX_FILES = 300;

export interface IsolatedCapture {
  files: ExternalChangeFile[];
  filesTruncated: boolean;
  diff: string;
  diffTruncated: boolean;
  digest: string;
  baseline: Record<string, string | null>;
}

export interface IsolatedWorkspace {
  gitRoot: string;
  execWorkspace: string;
  cleanup(): Promise<void>;
  capture(snapshotDir: string): Promise<IsolatedCapture>;
}

interface CaptureInput {
  worktreePath: string;
  baselineCommit: string;
  baseline: Record<string, string | null>;
}

function insideRoot(root: string, path: string): string | null {
  const base = resolve(root);
  const absolute = resolve(base, path);
  const rel = relative(base, absolute);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null;
  return absolute;
}

async function gitRootOf(workspace: string): Promise<string> {
  const root = (await tryGit(workspace, ['rev-parse', '--show-toplevel']))?.trim();
  if (!root) throw new Error('写模式需要 Git 工作区（当前目录不在 Git 仓库内）');
  const head = (await tryGit(root, ['rev-parse', '--verify', 'HEAD']))?.trim();
  if (!head) throw new Error('写模式需要 Git 工作区且至少有一次提交');
  return resolve(root);
}

function workspaceRel(gitRoot: string, workspace: string): string {
  const rel = relative(gitRoot, resolve(workspace));
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('工作区不在 Git 仓库根目录内');
  return rel;
}

function statusPaths(output: string): string[] {
  const tokens = output.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (path && !forbiddenExternalPath(path)) paths.push(path);
    if (code.includes('R') || code.includes('C')) i += 1;
  }
  return [...new Set(paths)];
}

/** 把原工作区未提交的改动/未跟踪文件叠加到 worktree，避免外部代理只看到 HEAD。 */
async function overlayDirty(gitRoot: string, worktreePath: string): Promise<void> {
  const status = await runGit(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  for (const path of statusPaths(status)) {
    const source = insideRoot(gitRoot, path);
    const target = insideRoot(worktreePath, path);
    if (!source || !target) continue;
    if (existsSync(source) && !isPlainFile(source)) continue;
    if (!existsSync(source)) {
      if (existsSync(target) && !lstatSync(target).isDirectory()) unlinkSync(target);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(source));
  }
}

async function removeForbiddenTracked(worktreePath: string): Promise<void> {
  const output = await runGit(worktreePath, ['ls-files', '-z']);
  for (const path of output.split('\0').filter((item) => item && forbiddenExternalPath(item))) {
    const target = insideRoot(worktreePath, path);
    if (!target || !existsSync(target)) continue;
    if (!lstatSync(target).isDirectory()) unlinkSync(target);
  }
}

async function commitBaseline(worktreePath: string): Promise<string> {
  await runGit(worktreePath, ['add', '-A', '--', '.']);
  await runGit(worktreePath, [
    '-c',
    'user.name=maharness',
    '-c',
    'user.email=maharness@local',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--no-verify',
    '--allow-empty',
    '-q',
    '-m',
    'maharness external baseline',
  ]);
  return (await runGit(worktreePath, ['rev-parse', 'HEAD'])).trim();
}

async function baselineHashes(worktreePath: string, gitRoot: string): Promise<Record<string, string | null>> {
  const output = await runGit(worktreePath, ['ls-files', '-z']);
  const map: Record<string, string | null> = {};
  for (const path of output.split('\0').filter((item) => item && !forbiddenExternalPath(item))) {
    const file = insideRoot(gitRoot, path);
    map[path] = file ? hashFile(file) : null;
  }
  return map;
}

function changeStatus(code: string): ExternalChangeStatus {
  if (code.startsWith('A')) return 'added';
  if (code.startsWith('D')) return 'deleted';
  return 'modified';
}

function parseNameStatus(output: string): { path: string; status: ExternalChangeStatus }[] {
  const tokens = output.split('\0');
  const entries: { path: string; status: ExternalChangeStatus }[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const path = tokens[i + 1];
    if (path) entries.push({ path, status: changeStatus(tokens[i]) });
  }
  return entries;
}

function snapshotFile(worktreePath: string, snapshotDir: string, path: string): string | null {
  const file = insideRoot(worktreePath, path);
  if (!file || !isPlainFile(file)) return null;
  const target = safeExternalPath(snapshotDir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, readFileSync(file));
  return hashFile(file);
}

async function captureChange(input: CaptureInput, snapshotDir: string): Promise<IsolatedCapture> {
  await runGit(input.worktreePath, ['add', '-A', '--', '.']);
  const raw = await runGit(input.worktreePath, ['diff', '--cached', '--no-renames', '--name-status', '-z', input.baselineCommit]);
  const entries = parseNameStatus(raw).filter((entry) => !forbiddenExternalPath(entry.path));
  const kept = entries.slice(0, MAX_FILES);
  mkdirSync(snapshotDir, { recursive: true });
  const files: ExternalChangeFile[] = [];
  for (const entry of kept) {
    if (entry.status === 'deleted') {
      files.push({ path: entry.path, status: 'deleted', hash: null });
      continue;
    }
    const hash = snapshotFile(input.worktreePath, snapshotDir, entry.path);
    if (hash !== null) files.push({ path: entry.path, status: entry.status, hash });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const rawDiff = await runGit(input.worktreePath, [
    'diff',
    '--cached',
    '--no-renames',
    '--no-color',
    '--no-ext-diff',
    input.baselineCommit,
  ]);
  const baseline: Record<string, string | null> = {};
  for (const file of files) baseline[file.path] = input.baseline[file.path] ?? null;
  return {
    files,
    filesTruncated: entries.length > kept.length,
    diff: rawDiff.length > MAX_DIFF_CHARS ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff,
    diffTruncated: rawDiff.length > MAX_DIFF_CHARS,
    digest: sha256(JSON.stringify(files)),
    baseline,
  };
}

async function cleanupWorktree(gitRoot: string, worktreePath: string): Promise<void> {
  try {
    await runGit(gitRoot, ['worktree', 'remove', '--force', worktreePath]);
  } catch {
    /* 回退到目录清理 */
  }
  try {
    rmSync(worktreePath, { recursive: true, force: true });
  } catch {
    /* Windows 延迟释放忽略 */
  }
}

/** 创建隔离 Git worktree（叠加当前未提交改动），外部代理只在这个副本里写。 */
export async function createIsolatedWorkspace(workspace: string): Promise<IsolatedWorkspace> {
  const gitRoot = await gitRootOf(workspace);
  const rel = workspaceRel(gitRoot, workspace);
  const management = join(tmpdir(), 'maharness-external-worktrees');
  mkdirSync(management, { recursive: true });
  const worktreePath = join(management, randomUUID());
  await runGit(gitRoot, ['worktree', 'add', '--detach', worktreePath, 'HEAD']);
  try {
    await removeForbiddenTracked(worktreePath);
    await overlayDirty(gitRoot, worktreePath);
    const baselineCommit = await commitBaseline(worktreePath);
    const baseline = await baselineHashes(worktreePath, gitRoot);
    const input: CaptureInput = { worktreePath, baselineCommit, baseline };
    return {
      gitRoot,
      execWorkspace: rel ? join(worktreePath, rel) : worktreePath,
      cleanup: () => cleanupWorktree(gitRoot, worktreePath),
      capture: (snapshotDir: string) => captureChange(input, snapshotDir),
    };
  } catch (error) {
    await cleanupWorktree(gitRoot, worktreePath);
    throw error;
  }
}
