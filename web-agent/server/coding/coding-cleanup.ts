// server/coding/coding-cleanup.ts —— 清理 CodingSession 的持久 worktree 与本地分支。
import type { Store } from '../db';
import type { CodingSessionRow } from '../store/coding-repo';
import { CodingError } from './errors';
import type { GitWorkspace } from './git-workspace';

export interface CleanupDeps {
  git: GitWorkspace;
  store: Store;
  emit: (session: CodingSessionRow) => void;
}

/** 删除会话前要求复述分支名；有运行中轮次时拒绝，成功后标记 deleted 并广播刷新。 */
export function cleanupCodingSession(deps: CleanupDeps, session: CodingSessionRow, confirmBranch: unknown): CodingSessionRow {
  const expected = typeof confirmBranch === 'string' ? confirmBranch.trim() : '';
  if (!expected || expected !== session.branch) {
    throw new CodingError(400, 'CONFIRM_REQUIRED', `请输入分支名 ${session.branch} 以确认清理`);
  }
  if (session.status === 'deleted') return session;
  if (deps.store.coding.listRounds(session.id).some((round) => round.status === 'running')) {
    throw new CodingError(409, 'ROUND_RUNNING', '请先提交或放弃当前轮次再清理编码会话');
  }
  deps.git.removeWorktree(session);
  deps.store.coding.updateSession(session.id, { status: 'deleted', updatedAt: Date.now() });
  const updated = deps.store.coding.getSession(session.id) ?? { ...session, status: 'deleted' as const, updatedAt: Date.now() };
  deps.emit(updated);
  return updated;
}
