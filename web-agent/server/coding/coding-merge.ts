// server/coding/coding-merge.ts —— CodingSession 合并回基准分支：审批前预检与执行前复验、冲突中止回滚。
import type { CodingSessionRow } from '../store/coding-repo';
import { CodingError } from './errors';
import type { ChangeState } from './diff';
import type { ActionDeps, ActionPayload, ActionResult } from './coding-action-executor';
import type { GitWorkspace } from './git-workspace';

const MERGE_TIMEOUT_MS = 60_000;

function baseTip(git: GitWorkspace, session: CodingSessionRow, baseBranch: string): { ok: boolean; sha: string } {
  const ref = git.run(['-C', session.workspacePath, 'rev-parse', '--verify', `refs/heads/${baseBranch}^{commit}`]);
  return { ok: ref.ok, sha: ref.stdout.trim() };
}

/** 主工作区必须干净、当前就在目标基准分支，且（执行阶段）基准提交仍是审批时那一个。 */
export function assertMergeReady(git: GitWorkspace, session: CodingSessionRow, baseBranch: string, expectedBaseSha?: string): void {
  const current = git.currentBranch(session.workspacePath);
  if (current !== baseBranch) {
    throw new CodingError(
      409,
      'BASE_BRANCH_NOT_CHECKED_OUT',
      `主工作区当前在 ${current ?? 'detached HEAD'}，请先切换到 ${baseBranch} 再合并`,
    );
  }
  if (!git.isClean(session.workspacePath)) {
    throw new CodingError(409, 'MAIN_WORKSPACE_DIRTY', '主工作区有未提交变更，请先提交或清理后再合并');
  }
  if (!expectedBaseSha) return;
  const tip = baseTip(git, session, baseBranch);
  if (!tip.ok || tip.sha !== expectedBaseSha) {
    throw new CodingError(409, 'BASE_BRANCH_MOVED', '基准分支已更新，请重新审阅并发起合并');
  }
}

/**
 * 不触碰任何工作树的合并预检（git merge-tree --write-tree）。
 * 返回冲突文件数组；返回 undefined 表示当前 git 不支持/预检失败，此时退回执行阶段的冲突回滚。
 */
export function detectMergeConflicts(git: GitWorkspace, session: CodingSessionRow, baseSha: string, headSha: string): string[] | undefined {
  if (!headSha || baseSha === headSha) return [];
  const result = git.run(['-C', session.workspacePath, 'merge-tree', '--write-tree', '--name-only', baseSha, headSha], {
    timeoutMs: 30_000,
  });
  if (result.ok) return [];
  if (result.status !== 1) return undefined;
  const files: string[] = [];
  for (const line of result.stdout.split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) break;
    files.push(trimmed);
  }
  return files;
}

function mergeMessageOf(session: CodingSessionRow): string {
  const title = session.title.replace(/\s+/g, ' ').trim().slice(0, 100);
  return `Merge maharness coding session ${session.id}: ${title}`;
}

function conflictFiles(git: GitWorkspace, workspacePath: string): string[] {
  const result = git.run(['-C', workspacePath, 'diff', '--name-only', '--diff-filter=U']);
  return result.ok ? result.stdout.split(/\r?\n/).filter(Boolean) : [];
}

/** 审批前解析目标基准分支当前提交、检查主工作区条件并做无副作用冲突预检。 */
export function resolveMergeTarget(git: GitWorkspace, session: CodingSessionRow, baseBranch: string): string {
  const tip = baseTip(git, session, baseBranch);
  if (!tip.ok) throw new CodingError(400, 'BASE_BRANCH_MISSING', `基准分支不存在：${baseBranch}`);
  assertMergeReady(git, session, baseBranch, tip.sha);
  const conflicts = detectMergeConflicts(git, session, tip.sha, session.headSha);
  if (conflicts && conflicts.length) {
    throw new CodingError(409, 'MERGE_CONFLICT', `与基准分支 ${baseBranch} 存在合并冲突：${conflicts.join(', ')}`, {
      baseBranch,
      targetBaseSha: tip.sha,
      conflicts,
    });
  }
  return tip.sha;
}

export function executeMerge(deps: ActionDeps, session: CodingSessionRow, payload: ActionPayload, state: ChangeState): ActionResult {
  const baseBranch = payload.baseBranch || session.baseBranch || 'main';
  if (!payload.targetBaseSha) return { status: 'failed', error: '合并审批缺少基准提交，请重新发起合并' };
  try {
    assertMergeReady(deps.git, session, baseBranch, payload.targetBaseSha);
    const merged = deps.git.run(
      ['-C', session.workspacePath, 'merge', '--no-ff', '--no-edit', '-m', mergeMessageOf(session), `refs/heads/${payload.branch}`],
      { cwd: session.workspacePath, timeoutMs: MERGE_TIMEOUT_MS },
    );
    if (!merged.ok) {
      const conflicts = conflictFiles(deps.git, session.workspacePath);
      deps.git.run(['-C', session.workspacePath, 'merge', '--abort'], { timeoutMs: 30_000 });
      const detail = (merged.stderr || merged.stdout || '').trim().slice(0, 500);
      const resultBase = { action: 'merge' as const, baseBranch, branch: payload.branch, conflicts };
      if (conflicts.length) {
        return {
          status: 'failed',
          result: { ...resultBase, failure: 'merge_conflict' },
          error: `合并冲突，已中止并回滚主工作区：${conflicts.join(', ').slice(0, 400)}`,
        };
      }
      return {
        status: 'failed',
        result: { ...resultBase, failure: 'merge_failed' },
        error: `git merge 失败，已尝试回滚主工作区：${detail || '未知错误'}`,
      };
    }
    const mergedSha = deps.git.headSha(session.workspacePath);
    deps.store.coding.updateSession(session.id, { status: 'merged', updatedAt: Date.now() });
    return {
      status: 'executed',
      result: {
        action: 'merge',
        baseBranch,
        targetBaseSha: payload.targetBaseSha,
        mergedSha,
        branch: payload.branch,
        headSha: state.headSha,
      },
    };
  } catch (error) {
    if (error instanceof CodingError) return { status: 'failed', error: error.message };
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}
