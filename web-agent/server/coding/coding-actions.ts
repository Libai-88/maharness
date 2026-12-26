// server/coding/coding-actions.ts —— 编码动作（push / pr / delete_branch）的参数校验、审批载荷与文案。
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { CodingSessionRow } from '../store/coding-repo';
import type { ActionPayload } from './coding-action-executor';
import type { ChangeState } from './diff';
import type { GitWorkspace } from './git-workspace';
import { CodingError } from './errors';

export type CodingAction = 'push' | 'pr' | 'delete_branch' | 'merge';

export interface ActionInput {
  remote?: string;
  tokenRef?: string;
  baseBranch?: string;
  title?: string;
  body?: string;
  deleteRemote?: boolean;
}

export interface LocalEnginePort {
  run?: (
    id: string,
    req: { objective: string; mode: 'read' | 'review' | 'write'; workspace: string; timeoutMs?: number },
  ) => Promise<{ ok: boolean; answer?: string; error?: string; failure?: string }>;
}

export function safeReal(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return realpathSync(path);
  }
}

/** 校验工作区是普通 Git 仓库根目录（.git 为普通目录且有提交），拒绝嵌套 worktree/符号链接。 */
export function assertRepoRoot(repoReal: string, git: GitWorkspace): void {
  const gitDir = join(repoReal, '.git');
  let gitStat: ReturnType<typeof lstatSync>;
  try {
    gitStat = lstatSync(gitDir);
  } catch {
    throw new CodingError(400, 'INVALID_WORKSPACE_REPO', '工作区不是 Git 仓库根目录（缺少 .git）');
  }
  if (gitStat.isSymbolicLink() || !gitStat.isDirectory()) {
    throw new CodingError(400, 'INVALID_WORKSPACE_REPO', '工作区仓库的 .git 必须是普通目录（不支持嵌套 worktree）');
  }
  const top = git.run(['-C', repoReal, 'rev-parse', '--show-toplevel']);
  if (!top.ok || safeReal(top.stdout.trim()) !== repoReal) {
    throw new CodingError(400, 'INVALID_WORKSPACE_REPO', '只支持 Git 仓库根目录作为编码工作区');
  }
  const head = git.run(['-C', repoReal, 'rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) throw new CodingError(400, 'EMPTY_REPOSITORY', '工作区仓库还没有任何提交，无法创建编码会话');
}

const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/;
const SHORT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SECRET_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;

export function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function validateRef(value: string, label: string): string {
  if (!SHORT_REF_RE.test(value) || value.includes('..')) throw new CodingError(400, 'INVALID_REF', `${label} 名称不合法`);
  return value;
}

export function validateBaseBranch(value: string): string {
  if (!REF_RE.test(value) || value.includes('..') || value.startsWith('-')) throw new CodingError(400, 'INVALID_BRANCH', '分支名不合法');
  return value;
}

export function isCodingAction(value: string): value is CodingAction {
  return value === 'push' || value === 'pr' || value === 'delete_branch' || value === 'merge';
}

/** 构造审批绑定载荷：headSha + 全量 diff digest + branch；执行前会按同一载荷复验。 */
export function buildActionPayload(
  tenantId: string,
  session: CodingSessionRow,
  state: ChangeState,
  action: CodingAction,
  input: ActionInput,
  mergeTargetSha?: string,
): ActionPayload {
  const remote = validateRef(textField(input.remote) || 'origin', 'remote');
  const tokenRef = textField(input.tokenRef) || 'github.token';
  if (!SECRET_REF_RE.test(tokenRef)) throw new CodingError(400, 'INVALID_TOKEN_REF', 'tokenRef 格式不合法');
  const baseBranch = validateBaseBranch(textField(input.baseBranch) || session.baseBranch || 'main');
  if (action === 'merge' && !mergeTargetSha) {
    throw new CodingError(409, 'MERGE_TARGET_MISSING', '无法确定基准分支当前提交，请刷新后重试');
  }
  return {
    action,
    tenantId,
    codingSessionId: session.id,
    branch: session.branch,
    headSha: state.headSha,
    digest: state.digest,
    baseBranch,
    remote,
    tokenRef,
    ...(action === 'merge' ? { targetBaseSha: mergeTargetSha } : {}),
    ...(action === 'delete_branch' ? { deleteRemote: input.deleteRemote === true } : {}),
    ...(action === 'pr'
      ? {
          prTitle: (textField(input.title) || `maharness: ${session.title}`).slice(0, 200),
          prBody: textField(input.body).slice(0, 5000),
        }
      : {}),
  };
}

export function buildApprovalCopy(
  action: CodingAction,
  session: CodingSessionRow,
  state: ChangeState,
  payload: ActionPayload,
  input: ActionInput,
): { title: string; body: string } {
  const short = state.headSha.slice(0, 8);
  const files = `${state.filesChanged} 个文件`;
  const digest = state.digest.slice(0, 12);
  if (action === 'push') {
    return {
      title: `推送到 ${payload.remote}/${session.branch}`,
      body: `将 ${files}（${short}）推送到远程 ${payload.remote} 的分支 ${session.branch}。审批绑定 headSha 与完整 diff 摘要 ${digest}；推送前会重新校验，代码变化则拒绝执行。`,
    };
  }
  if (action === 'pr') {
    return {
      title: `创建 PR：${payload.prTitle}`,
      body: `在 GitHub 创建 PR：${session.branch} → ${payload.baseBranch}（${files}，${short}）。审批绑定 headSha 与完整 diff 摘要 ${digest}；创建前会重新校验。`,
    };
  }
  if (action === 'merge') {
    return {
      title: `合并回 ${payload.baseBranch}：${session.title}`,
      body: `在主工作区把 ${session.branch} 合并回 ${payload.baseBranch}（${files}，${short}）。审批绑定 headSha、diff 摘要 ${digest} 与基准提交 ${payload.targetBaseSha?.slice(0, 8) ?? '未知'}；执行前会重新校验主工作区分支、干净状态与基准提交，冲突时自动中止合并并回滚主工作区。`,
    };
  }
  const remoteNote = input.deleteRemote ? '并删除远端同名分支' : '仅删除本地 worktree 与分支';
  return {
    title: `删除编码分支 ${session.branch}`,
    body: `移除 worktree 与本地分支（${remoteNote}）。审批绑定 headSha ${short} 与 diff 摘要 ${digest}；代码变化则拒绝执行。此动作不可撤销。`,
  };
}
