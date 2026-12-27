// server/coding/coding-action-executor.ts —— 审批通过后的 CodingSession 动作执行（push / pr / delete_branch）。
// 批准只代表「审阅过这份 headSha+digest」；执行前必须重新校验工作树与内容摘要，变了就拒绝执行。
import type { Store } from '../db';
import type { SecretVault } from '../cards/secret-vault';
import type { CodingSessionRow } from '../store/coding-repo';
import { CodingError } from './errors';
import { computeChangeState, matchesApprovedState, type ChangeState } from './diff';
import type { GitWorkspace } from './git-workspace';
import { createAskPassEnv } from './askpass';
import { executeMerge } from './coding-merge';
import { createPullRequest, parseGitHubRemote, remoteNeedsHttpToken, sanitizeRemoteUrl } from './github';

export interface ActionPayload {
  action: 'push' | 'pr' | 'delete_branch' | 'merge';
  tenantId: string;
  codingSessionId: string;
  branch: string;
  headSha: string;
  digest: string;
  baseBranch?: string;
  /** merge 审批绑定的目标基准分支提交，主工作区基准移动时拒绝执行 */
  targetBaseSha?: string;
  remote: string;
  tokenRef: string;
  deleteRemote?: boolean;
  prTitle?: string;
  prBody?: string;
}

export interface ActionDeps {
  git: GitWorkspace;
  store: Store;
  vault: SecretVault;
  fetchImpl: typeof fetch;
}

export interface ActionResult {
  status: 'executed' | 'failed';
  result?: Record<string, unknown>;
  error?: string;
}

function scrub(text: string, token?: string): string {
  let out = text.replace(/(https?:\/\/)[^@\s/]+@/gi, '$1');
  if (token) out = out.split(token).join('***');
  return out.slice(0, 1000);
}

function remoteUrlOf(git: GitWorkspace, session: CodingSessionRow, remote: string): string {
  const result = git.run(['-C', session.workspacePath, 'remote', 'get-url', remote]);
  if (!result.ok || !result.stdout.trim()) {
    throw new CodingError(400, 'GIT_REMOTE_MISSING', `未找到 git 远程仓库：${remote}`);
  }
  return result.stdout.trim();
}

function pushEnvFor(
  contextDir: string,
  remoteUrl: string,
  tenantId: string,
  tokenRef: string,
  vault: SecretVault,
  codingSessionId?: string,
): { env: NodeJS.ProcessEnv; cleanup: () => void; token?: string } {
  if (!remoteNeedsHttpToken(remoteUrl)) return { env: {}, cleanup: () => {} };
  const token = vault.get(tenantId, tokenRef, { codingSessionId, subject: 'coding-push' });
  if (!token) {
    throw new CodingError(400, 'GIT_TOKEN_MISSING', `本机密钥保管库中没有 ${tokenRef}，请先通过安全卡片提交 GitHub 令牌`);
  }
  const askpass = createAskPassEnv(contextDir, token);
  return { env: askpass.env, cleanup: askpass.cleanup, token };
}

function pushBranch(
  git: GitWorkspace,
  session: CodingSessionRow,
  payload: ActionPayload,
  remoteUrl: string,
  vault: SecretVault,
): { output: string } {
  const contextDir = session.worktreePath.replace(/[\\/]worktree$/, '');
  const auth = pushEnvFor(contextDir, remoteUrl, payload.tenantId, payload.tokenRef, vault, session.id);
  try {
    const result = git.run(
      ['-C', session.worktreePath, 'push', payload.remote, `refs/heads/${payload.branch}:refs/heads/${payload.branch}`],
      { cwd: session.worktreePath, env: auth.env, timeoutMs: 120_000 },
    );
    if (!result.ok) {
      throw new CodingError(502, 'GIT_PUSH_FAILED', `git push 失败：${scrub((result.stderr || result.stdout).trim(), auth.token)}`);
    }
    return { output: scrub((result.stderr || result.stdout).trim(), auth.token) };
  } finally {
    auth.cleanup();
  }
}

async function executePr(
  deps: ActionDeps,
  session: CodingSessionRow,
  payload: ActionPayload,
  state: ChangeState,
  remoteUrl: string,
): Promise<ActionResult> {
  const repo = parseGitHubRemote(remoteUrl);
  if (!repo) return { status: 'failed', error: 'PR 仅支持 GitHub 远程仓库（HTTPS 或 git@github.com 形式）' };
  const token = deps.vault.get(payload.tenantId, payload.tokenRef, {
    codingSessionId: session.id,
    subject: 'coding-pr',
  });
  if (!token) return { status: 'failed', error: `本机密钥保管库中没有 ${payload.tokenRef}，请先提交 GitHub 令牌` };
  const base = payload.baseBranch || session.baseBranch || 'main';
  const title = (payload.prTitle || `maharness: ${session.title}`).slice(0, 200);
  const body =
    payload.prBody ||
    `由 maharness 本地 CodingSession 生成。\n\n- 分支：\`${payload.branch}\`\n- 提交：\`${state.headSha}\`\n- 变更文件：${state.filesChanged}\n- 审阅摘要：\`${state.digest.slice(0, 16)}\``;
  try {
    const pr = await createPullRequest(deps.fetchImpl, {
      remoteUrl,
      token,
      title,
      body,
      head: payload.branch,
      base,
    });
    return {
      status: 'executed',
      result: { action: 'pr', prNumber: pr.number, prUrl: pr.url, head: payload.branch, base, headSha: state.headSha },
    };
  } catch (error) {
    return { status: 'failed', error: scrub(error instanceof Error ? error.message : String(error), token) };
  }
}

function executeDeleteBranch(deps: ActionDeps, session: CodingSessionRow, payload: ActionPayload, remoteUrl: string): ActionResult {
  let remoteDeleted = false;
  if (payload.deleteRemote) {
    const auth = pushEnvFor(session.worktreePath.replace(/[\\/]worktree$/, ''), remoteUrl, payload.tenantId, payload.tokenRef, deps.vault);
    try {
      const removed = deps.git.run(['-C', session.workspacePath, 'push', payload.remote, '--delete', payload.branch], {
        env: auth.env,
        timeoutMs: 120_000,
      });
      if (!removed.ok) {
        return {
          status: 'failed',
          error: `删除远端分支失败：${scrub((removed.stderr || removed.stdout).trim(), auth.token)}`,
        };
      }
      remoteDeleted = true;
    } finally {
      auth.cleanup();
    }
  }
  deps.git.removeWorktree(session);
  deps.store.coding.updateSession(session.id, { status: 'deleted', updatedAt: Date.now() });
  return {
    status: 'executed',
    result: { action: 'delete_branch', deleted: true, branch: payload.branch, remoteDeleted, headSha: payload.headSha },
  };
}

/** 执行已批准的 CodingSession 动作；任何校验失败都返回 failed，由调用方回写卡片终态。 */
export async function executeApprovedAction(payload: ActionPayload, deps: ActionDeps): Promise<ActionResult> {
  const session = deps.store.coding.getSession(payload.codingSessionId);
  if (!session || session.tenantId !== payload.tenantId) return { status: 'failed', error: '编码会话不存在' };
  if (session.status !== 'active') return { status: 'failed', error: '编码会话已关闭，不能执行该动作' };
  let state: ChangeState;
  let remoteUrl = '';
  try {
    state = computeChangeState(deps.git, session);
    if (!matchesApprovedState(state, payload)) {
      return {
        status: 'failed',
        error: `变更已过期，请重新审阅（审批绑定 ${payload.headSha.slice(0, 8)}/${payload.digest.slice(0, 8)}，当前 ${state.headSha.slice(0, 8)}/${state.digest.slice(0, 8)}，未提交变更 ${state.dirtyFiles} 个）`,
      };
    }
    if (payload.action === 'merge') return executeMerge(deps, session, payload, state);
    remoteUrl = remoteUrlOf(deps.git, session, payload.remote);
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
  try {
    if (payload.action === 'push') {
      const pushed = pushBranch(deps.git, session, payload, remoteUrl, deps.vault);
      return {
        status: 'executed',
        result: {
          action: 'push',
          remote: payload.remote,
          remoteUrl: sanitizeRemoteUrl(remoteUrl),
          branch: payload.branch,
          headSha: state.headSha,
          output: pushed.output,
        },
      };
    }
    if (payload.action === 'pr') return await executePr(deps, session, payload, state, remoteUrl);
    if (payload.action === 'delete_branch') return executeDeleteBranch(deps, session, payload, remoteUrl);
    return { status: 'failed', error: '未知的编码动作' };
  } catch (error) {
    if (error instanceof CodingError) return { status: 'failed', error: scrub(error.message) };
    return { status: 'failed', error: scrub(error instanceof Error ? error.message : String(error)) };
  }
}
