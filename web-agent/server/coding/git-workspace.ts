// server/coding/git-workspace.ts —— 隔离 Git 执行与持久 worktree 校验（仅本机，单机 Agent Harness）。
// 安全约束：忽略用户/系统 git 配置与 hooks；worktree 必须位于 data/coding/<id>/worktree；
// .git 必须是只读普通文件且 gitdir 指向原仓库 .git/worktrees；拒绝 symlink/junction 逃逸。
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { CodingError } from './errors';

export interface GitResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface GitRunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface WorktreeIdentity {
  id: string;
  workspacePath: string;
  worktreePath: string;
  branch: string;
}

const SESSION_ID_RE = /^cs_[a-z0-9]{8,32}$/;
const MAX_BUFFER = 32 * 1024 * 1024;
const DEV_NULL = process.platform === 'win32' ? 'NUL' : '/dev/null';

export function canonicalPath(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeRealpath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return realpathSync(path);
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(canonicalPath(parent), canonicalPath(child));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

function stripNewlines(text: string): string {
  return text.replace(/\r?\n$/, '');
}

export class GitWorkspace {
  private readonly configArgs: string[];
  private readonly baseEnvFixed: NodeJS.ProcessEnv;

  constructor(
    private readonly codingRoot: string,
    hooksDir: string,
  ) {
    mkdirSync(codingRoot, { recursive: true, mode: 0o700 });
    mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
    this.configArgs = [
      '-c',
      `core.hooksPath=${hooksDir}`,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.sshCommand=ssh -o BatchMode=yes',
    ];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: DEV_NULL,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? 'maharness',
      GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? 'maharness@local',
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? 'maharness',
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? 'maharness@local',
    };
    this.baseEnvFixed = env;
  }

  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...this.baseEnvFixed, ...extra };
  }

  run(args: string[], options: GitRunOptions = {}): GitResult {
    const result = spawnSync('git', [...this.configArgs, ...args], {
      cwd: options.cwd,
      env: this.env(options.env),
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    });
    if (result.error) {
      return { ok: false, status: null, stdout: result.stdout ?? '', stderr: result.error.message };
    }
    return { ok: result.status === 0, status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }

  runOrThrow(args: string[], options: GitRunOptions = {}, what = 'git 命令失败'): string {
    const result = this.run(args, options);
    if (!result.ok) {
      const detail = (result.stderr || result.stdout || '').trim().slice(0, 500);
      throw new CodingError(500, 'GIT_FAILED', `${what}：${detail || `exit ${result.status}`}`);
    }
    return result.stdout;
  }

  runBinary(args: string[], options: GitRunOptions = {}): Buffer {
    const result = spawnSync('git', [...this.configArgs, ...args], {
      cwd: options.cwd,
      env: this.env(options.env),
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      throw new CodingError(500, 'GIT_FAILED', `git 命令失败：${result.error?.message ?? stripNewlines(String(result.stderr ?? ''))}`);
    }
    return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '');
  }

  headSha(repoOrWorktree: string): string {
    return this.runOrThrow(['-C', repoOrWorktree, 'rev-parse', 'HEAD'], {}, '读取 HEAD 失败').trim();
  }

  currentBranch(repo: string): string | undefined {
    const result = this.run(['-C', repo, 'symbolic-ref', '--quiet', '--short', 'HEAD']);
    return result.ok ? result.stdout.trim() : undefined;
  }

  statusPorcelain(worktree: string): string[] {
    const out = this.runOrThrow(['-C', worktree, 'status', '--porcelain'], {}, '读取工作树状态失败');
    return out.split(/\r?\n/).filter(Boolean);
  }

  isClean(worktree: string): boolean {
    return this.statusPorcelain(worktree).length === 0;
  }

  /** 校验并返回 worktree 内 .git 文件指向的 admin 目录（必须在仓库 .git/worktrees 下）。 */
  private inspectWorktreeGitFile(worktree: string, repoPath: string): { gitFile: string; adminDir: string } {
    const repoReal = safeRealpath(repoPath);
    const repoGit = join(repoReal, '.git');
    let repoGitStat: ReturnType<typeof lstatSync>;
    try {
      repoGitStat = lstatSync(repoGit);
    } catch {
      throw new CodingError(400, 'INVALID_WORKSPACE_REPO', '工作区不是有效的 Git 仓库（缺少 .git 目录）');
    }
    if (repoGitStat.isSymbolicLink() || !repoGitStat.isDirectory()) {
      throw new CodingError(400, 'INVALID_WORKSPACE_REPO', '工作区仓库的 .git 必须是普通目录');
    }
    const gitFile = join(worktree, '.git');
    let gitStat: ReturnType<typeof lstatSync>;
    try {
      gitStat = lstatSync(gitFile);
    } catch {
      throw new CodingError(409, 'WORKTREE_GIT_MISSING', '工作树缺少 .git 文件（禁止主仓库模式运行）');
    }
    if (gitStat.isSymbolicLink() || !gitStat.isFile()) {
      throw new CodingError(409, 'WORKTREE_GIT_UNSAFE', '工作树 .git 必须是普通文件，不能是链接或目录');
    }
    const content = readFileSync(gitFile, 'utf8');
    const match = /^gitdir: (.+)\r?\n?$/.exec(content);
    if (!match) throw new CodingError(409, 'WORKTREE_GIT_UNSAFE', '工作树 .git 文件内容非法');
    const rawTarget = match[1].trim();
    const target = isAbsolute(rawTarget) ? rawTarget : resolve(dirname(gitFile), rawTarget);
    let adminReal: string;
    try {
      adminReal = safeRealpath(target);
    } catch {
      throw new CodingError(409, 'WORKTREE_GIT_UNSAFE', '工作树 .git 指向的 gitdir 不存在');
    }
    const allowedRoot = join(safeRealpath(repoGit), 'worktrees');
    if (!isInside(allowedRoot, adminReal)) {
      throw new CodingError(409, 'WORKTREE_GIT_ESCAPE', '工作树 .git 指向原仓库 .git/worktrees 之外的路径');
    }
    const backPointer = join(adminReal, 'gitdir');
    try {
      const recorded = readFileSync(backPointer, 'utf8').trim();
      const recordedAbs = isAbsolute(recorded) ? recorded : resolve(adminReal, recorded);
      if (canonicalPath(recordedAbs) !== canonicalPath(gitFile)) {
        throw new CodingError(409, 'WORKTREE_GIT_MISMATCH', '工作树 .git 反向指针与原仓库登记不一致');
      }
    } catch (error) {
      if (error instanceof CodingError) throw error;
      throw new CodingError(409, 'WORKTREE_GIT_UNSAFE', '工作树 gitdir 缺少反向指针，拒绝操作');
    }
    return { gitFile, adminDir: adminReal };
  }

  private protectGitFile(worktree: string, repoPath: string): void {
    const { gitFile } = this.inspectWorktreeGitFile(worktree, repoPath);
    chmodSync(gitFile, 0o444);
    const mode = lstatSync(gitFile).mode;
    if ((mode & 0o222) !== 0) {
      throw new CodingError(500, 'WORKTREE_GIT_NOT_READONLY', '无法将工作树 .git 设为只读');
    }
  }

  /** 持久 worktree 完整性校验：路径、符号链接/junction 逃逸、.git 指向与只读位。 */
  assertWorktree(session: WorktreeIdentity): void {
    if (!SESSION_ID_RE.test(session.id)) {
      throw new CodingError(400, 'INVALID_CODING_SESSION_ID', 'CodingSession id 非法');
    }
    const rootReal = safeRealpath(this.codingRoot);
    const contextDir = join(rootReal, session.id);
    const expected = join(contextDir, 'worktree');
    if (canonicalPath(session.worktreePath) !== canonicalPath(expected)) {
      throw new CodingError(409, 'WORKTREE_PATH_MISMATCH', '工作树路径不在 maharness 数据目录的归属位置');
    }
    for (const dir of [contextDir, expected]) {
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(dir);
      } catch {
        throw new CodingError(409, 'WORKTREE_MISSING', '工作树不存在或已被移除');
      }
      if (stat.isSymbolicLink()) {
        throw new CodingError(409, 'WORKTREE_SYMLINK_ESCAPE', '工作树路径是符号链接/junction，已拒绝访问');
      }
      if (!stat.isDirectory()) throw new CodingError(409, 'WORKTREE_MISSING', '工作树路径不是目录');
    }
    if (canonicalPath(safeRealpath(expected)) !== canonicalPath(expected)) {
      throw new CodingError(409, 'WORKTREE_SYMLINK_ESCAPE', '工作树真实路径与登记位置不一致');
    }
    let repoReal: string;
    try {
      repoReal = safeRealpath(session.workspacePath);
    } catch {
      throw new CodingError(409, 'WORKSPACE_MISSING', '原工作区已不存在');
    }
    const { gitFile, adminDir } = this.inspectWorktreeGitFile(expected, repoReal);
    const gitMode = lstatSync(gitFile).mode;
    if ((gitMode & 0o222) !== 0) {
      throw new CodingError(409, 'WORKTREE_GIT_WRITABLE', '工作树 .git 文件失去只读保护，已拒绝操作');
    }
    // 确认 git 自己解析出的 gitdir 与文件指向一致，防止配置/环境把操作导去别的仓库。
    const actual = this.run(['-C', expected, 'rev-parse', '--absolute-git-dir'], { cwd: expected });
    if (!actual.ok) throw new CodingError(409, 'WORKTREE_GIT_UNSAFE', '无法解析工作树 gitdir');
    const resolvedActual = safeRealpath(actual.stdout.trim());
    if (canonicalPath(resolvedActual) !== canonicalPath(adminDir)) {
      throw new CodingError(409, 'WORKTREE_GIT_MISMATCH', '工作树实际 gitdir 与 .git 文件不一致');
    }
  }

  /** 创建 linked worktree（分支 maharness/coding-<id>），随后锁定 .git 只读。 */
  createWorktree(repoPath: string, id: string, branch: string, baseSha: string): { worktreePath: string; contextDir: string } {
    if (!SESSION_ID_RE.test(id)) throw new CodingError(400, 'INVALID_CODING_SESSION_ID', 'CodingSession id 非法');
    const repoReal = safeRealpath(repoPath);
    const rootReal = safeRealpath(this.codingRoot);
    const contextDir = join(rootReal, id);
    const worktreePath = join(contextDir, 'worktree');
    mkdirSync(contextDir, { recursive: true, mode: 0o700 });
    const created = this.run(['-C', repoReal, 'worktree', 'add', '-b', branch, worktreePath, baseSha], { timeoutMs: 60_000 });
    if (!created.ok) {
      this.cleanupFailedCreate(repoReal, contextDir, branch);
      throw new CodingError(
        500,
        'WORKTREE_CREATE_FAILED',
        `创建 worktree 失败：${(created.stderr || created.stdout).trim().slice(0, 500)}`,
      );
    }
    try {
      this.protectGitFile(worktreePath, repoReal);
    } catch (error) {
      this.cleanupFailedCreate(repoReal, contextDir, branch);
      throw error;
    }
    return { worktreePath, contextDir };
  }

  private cleanupFailedCreate(repo: string, contextDir: string, branch: string): void {
    try {
      this.run(['-C', repo, 'worktree', 'prune']);
    } catch {
      /* best-effort */
    }
    try {
      if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    try {
      this.run(['-C', repo, 'branch', '-D', branch]);
    } catch {
      /* best-effort */
    }
  }

  /** 若存在上一轮遗留的未提交改动（如崩溃），先快照提交，避免新轮次混入旧改动。 */
  commitIfDirty(worktree: string, message: string): string | undefined {
    const dirty = this.statusPorcelain(worktree);
    if (!dirty.length) return undefined;
    return this.commitAll(worktree, message);
  }

  commitAll(worktree: string, message: string): string {
    this.runOrThrow(['-C', worktree, 'add', '-A'], {}, '暂存变更失败');
    const staged = this.run(['-C', worktree, 'diff', '--cached', '--quiet']);
    if (staged.ok) return this.headSha(worktree);
    const firstLine =
      message
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? 'coding round';
    const commit = this.run(['-C', worktree, 'commit', '--no-verify', '-m', `maharness: ${firstLine.slice(0, 120)}`], {
      cwd: worktree,
      env: this.env(),
      timeoutMs: 60_000,
    });
    if (!commit.ok) {
      throw new CodingError(500, 'COMMIT_FAILED', `提交本轮变更失败：${(commit.stderr || commit.stdout).trim().slice(0, 500)}`);
    }
    return this.headSha(worktree);
  }

  /** 安全检查后强制移除 worktree 与本地分支。 */
  removeWorktree(session: WorktreeIdentity): void {
    this.assertWorktree(session);
    const repoReal = safeRealpath(session.workspacePath);
    const rootReal = safeRealpath(this.codingRoot);
    const contextDir = join(rootReal, session.id);
    const removed = this.run(['-C', repoReal, 'worktree', 'remove', '--force', session.worktreePath], { timeoutMs: 60_000 });
    if (!removed.ok) {
      // 工作树可能已被外部移动：仍清理属于自己的 contextDir，并 prune 登记。
      try {
        if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
      this.run(['-C', repoReal, 'worktree', 'prune']);
    }
    this.run(['-C', repoReal, 'branch', '-D', session.branch]);
    try {
      if (existsSync(contextDir)) rmSync(contextDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }

  /** 仅测试/诊断用：读取符号链接目标（不跟随）。 */
  linkTarget(path: string): string | undefined {
    try {
      return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
    } catch {
      return undefined;
    }
  }
}
