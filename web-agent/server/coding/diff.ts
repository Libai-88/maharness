// server/coding/diff.ts —— CodingSession 变更审阅状态：复用 C2 的 changeId/digest 口径（全量二进制 diff）。
import { createHash } from 'node:crypto';
import type { CodingSessionRow } from '../store/coding-repo';
import type { GitWorkspace } from './git-workspace';
import { CodingError } from './errors';

export const MAX_DIFF_TEXT = 200_000;

export interface ChangeFile {
  path: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface ChangeState {
  baseSha: string;
  headSha: string;
  branch: string;
  digest: string;
  changeId: string;
  text: string;
  files: ChangeFile[];
  filesChanged: number;
  dirtyFiles: number;
  truncated: boolean;
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function parseNumstat(output: string): ChangeFile[] {
  const files: ChangeFile[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [addRaw, delRaw, ...rest] = line.split('\t');
    const path = rest.join('\t').trim();
    if (!path) continue;
    const binary = addRaw === '-' || delRaw === '-';
    files.push({
      path,
      additions: binary ? null : Number(addRaw) || 0,
      deletions: binary ? null : Number(delRaw) || 0,
      binary,
    });
  }
  return files;
}

/** 计算任意提交区间（fromSha..toSha）的审阅状态；dirtyFiles 由调用方按需填入。 */
function computeRangeState(git: GitWorkspace, session: CodingSessionRow, fromSha: string, toSha: string): ChangeState {
  git.assertWorktree(session);
  const worktree = session.worktreePath;
  const binaryDiff = git.runBinary(['-C', worktree, 'diff', '--binary', `${fromSha}..${toSha}`]);
  const digest = sha256(binaryDiff);
  const changeId = `chg_${sha256(`${fromSha}:${toSha}`).slice(0, 20)}`;
  const diffText = git.run(['-C', worktree, 'diff', '--no-color', '--unified=3', `${fromSha}..${toSha}`], { timeoutMs: 30_000 });
  const rawText = diffText.ok ? diffText.stdout : diffText.stderr;
  const truncated = rawText.length > MAX_DIFF_TEXT;
  const text = truncated ? `${rawText.slice(0, MAX_DIFF_TEXT)}\n…（diff 过长，已截断；完整内容以 digest 绑定）\n` : rawText;
  const numstat = git.run(['-C', worktree, 'diff', '--numstat', `${fromSha}..${toSha}`]);
  const files = numstat.ok ? parseNumstat(numstat.stdout) : [];
  return {
    baseSha: fromSha,
    headSha: toSha,
    branch: session.branch,
    digest,
    changeId,
    text,
    files,
    filesChanged: files.length,
    dirtyFiles: 0,
    truncated,
  };
}

/** 计算当前分支相对 baseSha 的完整 diff 摘要（含二进制），并附上截断后的审阅文本。 */
export function computeChangeState(git: GitWorkspace, session: CodingSessionRow): ChangeState {
  git.assertWorktree(session);
  const headSha = git.headSha(session.worktreePath);
  const state = computeRangeState(git, session, session.baseSha, headSha);
  state.dirtyFiles = git.statusPorcelain(session.worktreePath).length;
  return state;
}

/** 单轮次 diff：固定为 round.baseSha..round.headSha，不随当前会话 head 变化。 */
export function computeRoundChangeState(git: GitWorkspace, session: CodingSessionRow, baseSha: string, headSha: string): ChangeState {
  const exists = git.run(['-C', session.worktreePath, 'cat-file', '-e', `${headSha}^{commit}`]);
  if (!exists.ok) throw new CodingError(404, 'ROUND_COMMIT_MISSING', '本轮提交已不在 worktree 仓库中');
  return computeRangeState(git, session, baseSha, headSha);
}

/** 审批执行前复验：工作树干净且 headSha / digest / branch 与审阅时完全一致。 */
export function matchesApprovedState(state: ChangeState, approved: { headSha?: unknown; digest?: unknown; branch?: unknown }): boolean {
  return (
    state.dirtyFiles === 0 && state.headSha === approved.headSha && state.digest === approved.digest && state.branch === approved.branch
  );
}
