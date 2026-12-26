// server/coding/coding-request.ts —— 发起 CodingSession 审批动作前的载荷与文案构造。
import type { CodingSessionRow } from '../store/coding-repo';
import type { ActionPayload } from './coding-action-executor';
import {
  type ActionInput,
  type CodingAction,
  buildActionPayload,
  buildApprovalCopy,
  textField,
  validateBaseBranch,
} from './coding-actions';
import { resolveMergeTarget } from './coding-merge';
import type { ChangeState } from './diff';
import { CodingError } from './errors';
import type { GitWorkspace } from './git-workspace';

export interface PreparedCodingAction {
  payload: ActionPayload;
  cardCopy: { title: string; body: string };
}

/** 统一入口：校验目标分支/变更存在性，并为 merge 绑定目标基准提交。 */
export function prepareCodingActionRequest(
  git: GitWorkspace,
  tenantId: string,
  session: CodingSessionRow,
  state: ChangeState,
  action: CodingAction,
  input: ActionInput,
): PreparedCodingAction {
  if ((action === 'push' || action === 'pr' || action === 'merge') && state.headSha === state.baseSha) {
    throw new CodingError(400, 'NO_CHANGES', action === 'merge' ? '当前会话还没有可合并的提交' : '当前会话还没有可推送的提交');
  }
  const baseBranch = validateBaseBranch(textField(input.baseBranch) || session.baseBranch || 'main');
  const mergeTargetSha = action === 'merge' ? resolveMergeTarget(git, session, baseBranch) : undefined;
  const payload = buildActionPayload(tenantId, session, state, action, input, mergeTargetSha);
  const cardCopy = buildApprovalCopy(action, session, state, payload, input);
  return { payload, cardCopy };
}
