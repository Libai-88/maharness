// server/coding/diff.ts —— CodingSession 变更审阅状态：复用 C2 的 changeId/digest 口径（全量二进制 diff）。
import { createHash } from 'node:crypto';
import type { CodingSessionRow } from '../store/coding-repo';
import type { GitWorkspace } from './git-workspace';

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

/** 计算当前分支相对 baseSha 的完整 diff 摘要（含二进制），并附上截断后的审阅文本。 */
export function computeChangeState(git: GitWorkspace, session: CodingSessionRow): ChangeState {
  git.assertWorktree(session);
  const worktree = session.worktreePath;
  const headSha = git.headSha(worktree);
  const baseSha = session.baseSha;
  const binaryDiff = git.runBinary(['-C', worktree, 'diff', '--binary', `${baseSha}..${headSha}`]);
  const digest = sha256(binaryDiff);
  const changeId = `chg_${sha256(`${baseSha}:${headSha}`).slice(0, 20)}`;
  const diffText = git.run(['-C', worktree, 'diff', '--no-color', '--unified=3', `${baseSha}..${headSha}`], { timeoutMs: 30_000 });
  const rawText = diffText.ok ? diffText.stdout : diffText.stderr;
  const truncated = rawText.length > MAX_DIFF_TEXT;
  const text = truncated ? `${rawText.slice(0, MAX_DIFF_TEXT)}\n…（diff 过长，已截断；完整内容以 digest 绑定）\n` : rawText;
  const numstat = git.run(['-C', worktree, 'diff', '--numstat', `${baseSha}..${headSha}`]);
  const files = numstat.ok ? parseNumstat(numstat.stdout) : [];
  const dirtyFiles = git.statusPorcelain(worktree).length;
  return {
    baseSha,
    headSha,
    branch: session.branch,
    digest,
    changeId,
    text,
    files,
    filesChanged: files.length,
    dirtyFiles,
    truncated,
  };
}

/** 审批执行前复验：工作树干净且 headSha / digest / branch 与审阅时完全一致。 */
export function matchesApprovedState(state: ChangeState, approved: { headSha?: unknown; digest?: unknown; branch?: unknown }): boolean {
  return (
    state.dirtyFiles === 0 && state.headSha === approved.headSha && state.digest === approved.digest && state.branch === approved.branch
  );
}
