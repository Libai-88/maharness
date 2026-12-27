// server/coding/coding-round-ops.ts —— 轮次级操作：按轮次 diff 与安全回滚到某轮之前。
import type { Store } from '../db';
import type { CodingRoundRow, CodingSessionRow } from '../store/coding-repo';
import { computeRoundChangeState, type ChangeState } from './diff';
import { CodingError } from './errors';
import type { GitWorkspace } from './git-workspace';

export interface RoundOpsDeps {
  git: GitWorkspace;
  store: Store;
  emit: (tenantId: string, codingSessionId: string) => void;
}

function requireRound(deps: RoundOpsDeps, session: CodingSessionRow, roundId: string): CodingRoundRow {
  const round = deps.store.coding.getRound(roundId);
  if (!round || round.codingSessionId !== session.id || round.tenantId !== session.tenantId) {
    throw new CodingError(404, 'CODING_ROUND_NOT_FOUND', '编码轮次不存在');
  }
  return round;
}

/** 单轮 diff 固定绑定该轮 baseSha..headSha；已回滚轮次仍可查看历史变更。 */
export function readRoundDiff(deps: Pick<RoundOpsDeps, 'git' | 'store'>, session: CodingSessionRow, roundId: string): ChangeState {
  if (session.status === 'deleted') throw new CodingError(410, 'CODING_SESSION_CLOSED', '编码会话已删除');
  const round = requireRound(deps as RoundOpsDeps, session, roundId);
  if ((round.status !== 'completed' && round.status !== 'rolled_back') || !round.headSha || round.headSha === round.baseSha) {
    throw new CodingError(400, 'ROUND_NO_DIFF', '该轮次没有可查看的提交变更');
  }
  return computeRoundChangeState(deps.git, session, round.baseSha, round.headSha);
}

/** 回滚到本轮开始前：要求显式确认、工作树干净，且本轮提交仍在当前历史中。 */
export function rollbackToBeforeRound(
  deps: RoundOpsDeps,
  session: CodingSessionRow,
  roundId: string,
  confirm: unknown,
): { round: CodingRoundRow; rolledBack: string[] } {
  if (confirm !== true) throw new CodingError(400, 'CONFIRM_REQUIRED', '回滚会撤销本轮及之后的所有轮次，请确认后再执行');
  const round = requireRound(deps, session, roundId);
  const rounds = deps.store.coding.listRounds(session.id);
  if (rounds.some((item) => item.status === 'running')) {
    throw new CodingError(409, 'ROUND_RUNNING', '请先提交或放弃进行中的轮次再回滚');
  }
  if (round.status !== 'completed') {
    throw new CodingError(409, 'ROUND_NOT_ROLLBACKABLE', '只有已完成且尚未回滚的轮次可以回滚');
  }
  deps.git.assertWorktree(session);
  if (!deps.git.isClean(session.worktreePath)) {
    throw new CodingError(409, 'WORKTREE_DIRTY', '工作树有未提交变更，请先提交或放弃后再回滚');
  }
  const targetCommit = round.commitSha ?? round.headSha;
  if (!targetCommit) throw new CodingError(409, 'ROUND_NOT_ROLLBACKABLE', '本轮缺少提交记录，无法回滚');
  const exists = deps.git.run(['-C', session.worktreePath, 'cat-file', '-e', `${targetCommit}^{commit}`]);
  if (!exists.ok) throw new CodingError(409, 'ROUND_COMMIT_MISSING', '本轮提交已不在会话 worktree 中，无法回滚');
  const head = deps.git.headSha(session.worktreePath);
  const inHistory = deps.git.run(['-C', session.worktreePath, 'merge-base', '--is-ancestor', targetCommit, head]);
  const baseInHistory = deps.git.run(['-C', session.worktreePath, 'merge-base', '--is-ancestor', round.baseSha, head]);
  if (!inHistory.ok || !baseInHistory.ok) {
    throw new CodingError(409, 'ROUND_NOT_IN_HISTORY', '本轮提交已不在当前会话历史中（可能已回滚），请刷新轮次列表');
  }
  const reset = deps.git.run(['-C', session.worktreePath, 'reset', '--hard', round.baseSha], { timeoutMs: 30_000 });
  if (!reset.ok) {
    throw new CodingError(500, 'ROLLBACK_FAILED', `回滚工作树失败：${(reset.stderr || reset.stdout).trim().slice(0, 300)}`);
  }
  deps.git.run(['-C', session.worktreePath, 'clean', '-fd']);
  const cutoff = rounds.findIndex((item) => item.id === round.id);
  const rolledBack = rounds
    .slice(0, cutoff + 1)
    .filter((item) => item.status === 'completed')
    .map((item) => item.id);
  deps.store.coding.markRoundsRolledBack(rolledBack);
  deps.store.coding.updateSession(session.id, { headSha: round.baseSha, updatedAt: Date.now() });
  deps.emit(session.tenantId, session.id);
  const updated = deps.store.coding.getRound(round.id) ?? { ...round, status: 'rolled_back' as const };
  return { round: updated, rolledBack };
}
