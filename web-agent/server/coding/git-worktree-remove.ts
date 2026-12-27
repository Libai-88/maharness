// server/coding/git-worktree-remove.ts —— 安全移除 CodingSession worktree/分支；worktree 被外部删除时安全清理恢复。
import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CodingError } from './errors';
import { canonicalPath, type GitWorkspace, type WorktreeIdentity } from './git-workspace';

const SESSION_ID_RE = /^cs_[a-z0-9]{8,32}$/;

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function safeReal(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  }
}

function assertSafePathEntry(label: string, stat: ReturnType<typeof lstatSync> | null): void {
  if (stat?.isSymbolicLink()) {
    throw new CodingError(409, 'WORKTREE_SYMLINK_ESCAPE', `${label}是符号链接/junction，已拒绝访问`);
  }
  if (stat && !stat.isDirectory()) throw new CodingError(409, 'WORKTREE_MISSING', `${label}不是目录`);
}

function inspectRemovalTarget(session: WorktreeIdentity, codingRoot: string): { contextDir: string; worktreeExists: boolean } {
  if (!SESSION_ID_RE.test(session.id)) throw new CodingError(400, 'INVALID_CODING_SESSION_ID', 'CodingSession id 非法');
  const rootReal = safeReal(codingRoot);
  if (!rootReal) throw new CodingError(500, 'CODING_ROOT_MISSING', '编码数据目录不存在');
  const contextDir = join(rootReal, session.id);
  const expected = join(contextDir, 'worktree');
  if (canonicalPath(session.worktreePath) !== canonicalPath(expected)) {
    throw new CodingError(409, 'WORKTREE_PATH_MISMATCH', '工作树路径不在 maharness 数据目录的归属位置');
  }
  const contextStat = lstatOrNull(contextDir);
  const worktreeStat = lstatOrNull(expected);
  assertSafePathEntry('工作树目录', worktreeStat);
  assertSafePathEntry('会话数据目录', contextStat);
  return { contextDir, worktreeExists: !!worktreeStat };
}

/** worktree 目录被外部删除时：只清理归属自己的 contextDir、prune 登记并删除本地分支，拒绝任何链接路径。 */
function recoverMissingWorktree(git: GitWorkspace, session: WorktreeIdentity, contextDir: string): void {
  const repoReal = safeReal(session.workspacePath);
  if (repoReal && existsSync(join(repoReal, '.git'))) {
    git.run(['-C', repoReal, 'worktree', 'prune']);
    git.run(['-C', repoReal, 'branch', '-D', session.branch]);
  }
  try {
    if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
}

/** 安全检查后强制移除 worktree 与本地分支；worktree 被外部完整删除时走安全清理恢复。 */
export function removeCodingWorktree(git: GitWorkspace, codingRoot: string, session: WorktreeIdentity): void {
  const { contextDir, worktreeExists } = inspectRemovalTarget(session, codingRoot);
  if (!worktreeExists) {
    recoverMissingWorktree(git, session, contextDir);
    return;
  }
  git.assertWorktree(session);
  const repoReal = safeReal(session.workspacePath) ?? session.workspacePath;
  const removed = git.run(['-C', repoReal, 'worktree', 'remove', '--force', session.worktreePath], { timeoutMs: 60_000 });
  if (!removed.ok) {
    // 工作树可能已被外部移动：仍清理属于自己的 contextDir，并 prune 登记。
    try {
      if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    git.run(['-C', repoReal, 'worktree', 'prune']);
  }
  git.run(['-C', repoReal, 'branch', '-D', session.branch]);
  try {
    if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
}
