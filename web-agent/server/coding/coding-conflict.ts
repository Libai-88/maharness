// server/coding/coding-conflict.ts —— CodingSession 冲突人工解决工作流（在会话 worktree 内合并基准分支，主工作区零污染）。
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Store } from '../db';
import { CodingError } from './errors';
import type { GitWorkspace } from './git-workspace';
import type { CodingSessionRow } from '../store/coding-repo';

export type ConflictSegment = { type: 'text'; text: string } | { type: 'conflict'; ours: string; theirs: string; base?: string };

export interface ConflictFileDetail {
  path: string;
  binary: boolean;
  oursMissing?: boolean;
  theirsMissing?: boolean;
  baseMissing?: boolean;
  segments?: ConflictSegment[];
}

export interface BlockResolution {
  path: string;
  content?: string;
  blockChoices?: Array<'ours' | 'theirs' | 'both'>;
}

const MAX_TEXT_BYTES = 600_000;

function assertSafeRelativePath(worktree: string, filePath: string): string {
  if (!filePath || filePath.includes('\0')) throw new CodingError(400, 'INVALID_PATH', '非法冲突文件路径');
  const abs = resolve(worktree, filePath);
  const rel = relative(worktree, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new CodingError(400, 'PATH_TRAVERSAL', '冲突文件路径超出会话工作树');
  try {
    const realDir = realpathSync(dirname(abs));
    const realRoot = realpathSync(worktree);
    const realRel = relative(realRoot, realDir);
    if (realRel.startsWith('..') || isAbsolute(realRel)) throw new CodingError(400, 'PATH_TRAVERSAL', '冲突目录链接超出会话工作树');
  } catch (err) {
    if (err instanceof CodingError) throw err;
    // 新建或已删除冲突文件的父目录异常由后续读写兜底
  }
  return abs;
}

function isMarker(line: string, marker: string): boolean {
  return line.startsWith(marker) && (line.length === marker.length || /\s/.test(line[marker.length] ?? ''));
}

/** 解析 Git 冲突标记为文本段与冲突块序列；标记不成对时整体回退为普通文本保证不丢内容。 */
export function parseConflictSegments(text: string): ConflictSegment[] {
  const lines = text.split('\n');
  const out: ConflictSegment[] = [];
  let buffer: string[] = [];
  let cur: { ours: string[]; base: string[]; theirs: string[] } | undefined;
  let phase: 'ours' | 'base' | 'theirs' = 'ours';
  const flushText = () => {
    if (buffer.length) out.push({ type: 'text', text: buffer.join('\n') });
    buffer = [];
  };
  for (const line of lines) {
    if (!cur && isMarker(line, '<<<<<<<')) {
      flushText();
      cur = { ours: [], base: [], theirs: [] };
      phase = 'ours';
      continue;
    }
    if (cur) {
      if (isMarker(line, '|||||||') && phase === 'ours') {
        phase = 'base';
        continue;
      }
      if (/^={7}(?:\s|$)/.test(line) && phase !== 'theirs') {
        phase = 'theirs';
        continue;
      }
      if (isMarker(line, '>>>>>>>')) {
        const seg: ConflictSegment = { type: 'conflict', ours: cur.ours.join('\n'), theirs: cur.theirs.join('\n') };
        if (phase !== 'theirs' || cur.base.length) seg.base = cur.base.join('\n');
        out.push(seg);
        cur = undefined;
        continue;
      }
      cur[phase].push(line);
      continue;
    }
    buffer.push(line);
  }
  if (cur) return [{ type: 'text', text }];
  flushText();
  return out;
}

export function renderBlockChoices(segments: ConflictSegment[], choices: Array<'ours' | 'theirs' | 'both'>): string {
  const conflicts = segments.filter((s) => s.type === 'conflict');
  if (conflicts.length !== choices.length) {
    throw new CodingError(400, 'BLOCK_CHOICE_MISMATCH', `冲突块选择数量(${choices.length})与文件冲突块数(${conflicts.length})不一致`);
  }
  const blocks: string[] = [];
  let idx = 0;
  for (const seg of segments) {
    if (seg.type === 'text') {
      blocks.push(seg.text);
      continue;
    }
    const choice = choices[idx++];
    if (choice !== 'ours' && choice !== 'theirs' && choice !== 'both') {
      throw new CodingError(400, 'INVALID_BLOCK_CHOICE', '冲突块选择仅支持 ours / theirs / both');
    }
    blocks.push(choice === 'ours' ? seg.ours : choice === 'theirs' ? seg.theirs : `${seg.ours}\n${seg.theirs}`);
  }
  return blocks.join('\n');
}

export function listUnmergedPaths(git: GitWorkspace, worktree: string): string[] {
  const result = git.run(['-C', worktree, 'diff', '--name-only', '--diff-filter=U', '-z']);
  if (!result.ok) throw new CodingError(500, 'GIT_FAILED', `读取冲突文件失败：${result.stderr.slice(0, 300)}`);
  return result.stdout
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean);
}

function hasMergeHead(git: GitWorkspace, worktree: string): boolean {
  return git.run(['-C', worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;
}

function stageText(git: GitWorkspace, worktree: string, stage: 1 | 2 | 3, filePath: string): { text: string; missing: boolean } {
  const result = git.run(['-C', worktree, 'show', `:${stage}:${filePath}`]);
  if (!result.ok) return { text: '', missing: true };
  return { text: result.stdout, missing: false };
}

function fileDetail(git: GitWorkspace, worktree: string, filePath: string): ConflictFileDetail {
  const abs = assertSafeRelativePath(worktree, filePath);
  let worktreeText = '';
  try {
    const buf = readFileSync(abs);
    if (buf.includes(0) || buf.length > MAX_TEXT_BYTES) return { path: filePath, binary: true };
    worktreeText = buf.toString('utf8');
  } catch {
    worktreeText = '';
  }
  const base = stageText(git, worktree, 1, filePath);
  const ours = stageText(git, worktree, 2, filePath);
  const theirs = stageText(git, worktree, 3, filePath);
  return {
    path: filePath,
    binary: false,
    ...(base.missing ? { baseMissing: true } : {}),
    ...(ours.missing ? { oursMissing: true } : {}),
    ...(theirs.missing ? { theirsMissing: true } : {}),
    segments: parseConflictSegments(worktreeText),
  };
}

function commitCurrentMerge(git: GitWorkspace, worktree: string, store: Store, session: CodingSessionRow): string {
  const commit = git.run(['-C', worktree, 'commit', '--no-verify', '--no-edit'], { env: { GIT_EDITOR: 'true' } });
  if (!commit.ok) {
    throw new CodingError(409, 'CONFLICT_COMMIT_FAILED', `完成合并提交失败：${(commit.stderr || commit.stdout).trim().slice(0, 400)}`);
  }
  const head = git.runOrThrow(['-C', worktree, 'rev-parse', 'HEAD']).trim();
  store.coding.updateSession(session.id, { headSha: head, updatedAt: Date.now() });
  return head;
}

function assertBranchRef(git: GitWorkspace, worktree: string, baseBranch: string): void {
  if (!baseBranch || baseBranch.startsWith('-') || /\s/.test(baseBranch) || baseBranch.includes('..')) {
    throw new CodingError(400, 'INVALID_BASE_BRANCH', '基准分支名不合法');
  }
  const check = git.run(['-C', worktree, 'rev-parse', '--verify', `refs/heads/${baseBranch}^{commit}`]);
  if (!check.ok) throw new CodingError(404, 'BASE_BRANCH_NOT_FOUND', `本地基准分支不存在：${baseBranch}`);
}

export interface ConflictStartResult {
  merging: boolean;
  cleanMerge: boolean;
  baseBranch: string;
  conflicts: ConflictFileDetail[];
  headSha?: string;
}

export function startSessionConflictMerge(
  git: GitWorkspace,
  store: Store,
  session: CodingSessionRow,
  baseBranch: string,
): ConflictStartResult {
  if (session.status !== 'active') throw new CodingError(410, 'CODING_SESSION_CLOSED', '编码会话已关闭');
  const worktree = session.worktreePath;
  if (hasMergeHead(git, worktree)) {
    return {
      merging: true,
      cleanMerge: false,
      baseBranch,
      conflicts: listUnmergedPaths(git, worktree).map((p) => fileDetail(git, worktree, p)),
    };
  }
  if (git.run(['-C', worktree, 'status', '--porcelain']).stdout.trim()) {
    throw new CodingError(409, 'WORKTREE_DIRTY', '会话 worktree 有未提交变更，请先提交或放弃当前轮次');
  }
  assertBranchRef(git, worktree, baseBranch);
  const merge = git.run(['-C', worktree, 'merge', '--no-ff', '--no-commit', `refs/heads/${baseBranch}`], { timeoutMs: 60_000 });
  if (merge.ok) {
    const headSha = commitCurrentMerge(git, worktree, store, session);
    return { merging: false, cleanMerge: true, baseBranch, conflicts: [], headSha };
  }
  const paths = listUnmergedPaths(git, worktree);
  if (!paths.length || !hasMergeHead(git, worktree)) {
    if (hasMergeHead(git, worktree)) git.run(['-C', worktree, 'merge', '--abort']);
    throw new CodingError(409, 'CONFLICT_MERGE_FAILED', `合并基准分支失败：${(merge.stderr || merge.stdout).trim().slice(0, 400)}`);
  }
  return { merging: true, cleanMerge: false, baseBranch, conflicts: paths.map((p) => fileDetail(git, worktree, p)) };
}

export function readSessionConflicts(git: GitWorkspace, session: CodingSessionRow): { merging: boolean; conflicts: ConflictFileDetail[] } {
  if (!hasMergeHead(git, session.worktreePath)) return { merging: false, conflicts: [] };
  const paths = listUnmergedPaths(git, session.worktreePath);
  return { merging: true, conflicts: paths.map((p) => fileDetail(git, session.worktreePath, p)) };
}

function applyResolution(git: GitWorkspace, worktree: string, item: BlockResolution, unmergedSet: Set<string>): void {
  if (!item || typeof item.path !== 'string' || !unmergedSet.has(item.path)) {
    throw new CodingError(400, 'UNKNOWN_CONFLICT_PATH', `路径不在当前冲突文件列表中：${String(item?.path)}`);
  }
  const abs = assertSafeRelativePath(worktree, item.path);
  if (typeof item.content === 'string') {
    if (Buffer.byteLength(item.content, 'utf8') > MAX_TEXT_BYTES * 4) throw new CodingError(400, 'CONTENT_TOO_LARGE', '冲突解决内容过大');
    if (/^(?:<{7}|>{7})(?:\s|$)|^={7}\s*$/m.test(item.content)) {
      throw new CodingError(400, 'CONFLICT_MARKER_LEFT', `文件 ${item.path} 仍包含冲突标记行，请检查后再提交`);
    }
    writeFileSync(abs, item.content, 'utf8');
  } else if (Array.isArray(item.blockChoices)) {
    const current = readFileSync(abs, 'utf8');
    const segments = parseConflictSegments(current);
    writeFileSync(abs, renderBlockChoices(segments, item.blockChoices), 'utf8');
  } else {
    throw new CodingError(400, 'RESOLUTION_REQUIRED', `文件 ${item.path} 缺少 content 或 blockChoices`);
  }
  git.runOrThrow(['-C', worktree, 'add', '--', item.path], {}, `暂存冲突解决结果失败（${item.path}）`);
}

export function resolveSessionConflicts(
  git: GitWorkspace,
  store: Store,
  session: CodingSessionRow,
  body: { resolutions?: BlockResolution[]; finish?: boolean },
): { finished: boolean; remaining: string[]; headSha?: string } {
  if (!hasMergeHead(git, session.worktreePath)) throw new CodingError(409, 'CONFLICT_NOT_IN_PROGRESS', '当前会话不在合并冲突状态');
  const resolutions = Array.isArray(body.resolutions) ? body.resolutions : [];
  if (resolutions.length > 200) throw new CodingError(400, 'TOO_MANY_RESOLUTIONS', '单次最多提交 200 个文件解决结果');
  const unmerged = listUnmergedPaths(git, session.worktreePath);
  const unmergedSet = new Set(unmerged);
  for (const item of resolutions) applyResolution(git, session.worktreePath, item, unmergedSet);
  const remaining = listUnmergedPaths(git, session.worktreePath);
  if (remaining.length || body.finish === false) return { finished: false, remaining };
  const headSha = commitCurrentMerge(git, session.worktreePath, store, session);
  return { finished: true, remaining: [], headSha };
}

export function abortSessionConflictMerge(git: GitWorkspace, session: CodingSessionRow): { aborted: boolean } {
  if (!hasMergeHead(git, session.worktreePath)) return { aborted: false };
  git.runOrThrow(['-C', session.worktreePath, 'merge', '--abort'], {}, '中止合并失败');
  return { aborted: true };
}
