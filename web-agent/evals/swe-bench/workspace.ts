import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { GitWorkspace } from '../../server/coding/git-workspace';
import { classifySweRun, infraBlockedGrade } from './grader';
import {
  classifyUnittestResult,
  isUnittestStyleLabels,
  normalizeDjangoLabel,
  parseUnittestVerboseToIds,
  sanitizeDjangoLabels,
  toDottedTestLabel,
} from './django-runner';
import type { SweGradeResult, SweInternalInstance } from './types';

export interface WorktreeEnvOptions {
  cacheRoot: string;
  codingRoot: string;
  pythonExe: string;
  gitBin?: string;
  cloneTimeoutMs?: number;
  testTimeoutMs?: number;
  repoUrlFor?: (repo: string) => string;
}

const DEFAULT_PYTHON_CANDIDATES =
  process.platform === 'win32'
    ? ['D:/Temp/swe-py-venv/Scripts/python.exe', 'D:/PythonEnv/cpython-3.11.15-windows-x86_64-none/python.exe']
    : [];

export function resolvePythonExe(preferred?: string): string {
  if (preferred && existsSync(preferred)) return preferred;
  for (const c of DEFAULT_PYTHON_CANDIDATES) if (existsSync(c)) return c;
  return preferred || (process.platform === 'win32' ? 'python' : 'python3');
}

function git(args: string[], cwd: string, timeoutMs = 60_000): string {
  return execFileSync('git', args, {
    cwd,
    timeout: timeoutMs,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** 提取 unified diff 涉及的文件路径 */
export function patchFilePaths(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    if (!out.includes(m[2]!)) out.push(m[2]!);
  }
  return out;
}

/** 本地缓存仓库（--no-checkout 一次拉全历史 pack，避免 lazy blob 多次网络往返在弱网下失败）；直连失败自动回退公开加速镜像 */
export function ensureRepoCache(repo: string, opts: WorktreeEnvOptions): string {
  const dir = join(opts.cacheRoot, repo.replace(/\//g, '__'));
  mkdirSync(opts.cacheRoot, { recursive: true });
  if (existsSync(join(dir, '.git'))) {
    try {
      git(['rev-parse', '--git-dir'], dir, 15_000);
      return dir;
    } catch {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  {
    const urls = [
      opts.repoUrlFor ? opts.repoUrlFor(repo) : `https://github.com/${repo}.git`,
      ...(opts.repoUrlFor
        ? []
        : [`https://gh-proxy.com/https://github.com/${repo}.git`, `https://ghproxy.net/https://github.com/${repo}.git`]),
    ];
    let lastErr = '';
    for (const url of urls) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      try {
        git(['clone', '--no-checkout', url, dir], opts.cacheRoot, opts.cloneTimeoutMs ?? 600_000);
        return dir;
      } catch (err) {
        const e = err as { stderr?: string; message?: string };
        lastErr = (e.stderr || e.message || '').slice(0, 300);
        console.warn(`[swe-bench] clone ${repo} 失败（源 ${url.slice(0, 45)}），尝试下一源: ${lastErr.split('\n')[0]}`);
      }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    throw new Error(`仓库 ${repo} 所有克隆源均失败：${lastErr}`);
  }
}

function ensureCommit(repoDir: string, sha: string, timeoutMs = 300_000): void {
  try {
    git(['cat-file', '-e', `${sha}^{commit}`], repoDir, 30_000);
  } catch {
    git(['fetch', '--filter=blob:none', 'origin', sha], repoDir, timeoutMs);
    git(['cat-file', '-e', `${sha}^{commit}`], repoDir, 30_000);
  }
}

/** 规范化非标准补丁：为 --- /dev/null 新建文件块补齐标准 new file mode 头（git 2.54 缺头会误读 dev/null） */
export function normalizePatchHeaders(patchText: string): string {
  const lines = patchText.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    out.push(line);
    if (line.startsWith('diff --git ')) {
      let hasMode = false;
      let j = i + 1;
      for (; j < lines.length && !lines[j]!.startsWith('diff --git '); j += 1) {
        if (lines[j]!.startsWith('new file mode') || lines[j]!.startsWith('deleted file mode')) hasMode = true;
        if (lines[j]!.startsWith('--- ')) {
          if (!hasMode && lines[j] === '--- /dev/null') out.push('new file mode 100644');
          break;
        }
        out.push(lines[j]!);
        i = j;
      }
    }
  }
  const text = out.join('\n');
  return text.endsWith('\n') || !text ? text : `${text}\n`;
}

export function applyPatchFile(worktree: string, patchText: string, label: string): { ok: boolean; error?: string } {
  if (!patchText.trim()) return { ok: true };
  const file = join(worktree, `.maharness-${label}.patch`);
  try {
    writeFileSync(file, normalizePatchHeaders(patchText), 'utf8');
    git(['apply', '--whitespace=nowarn', file], worktree, 60_000);
    return { ok: true };
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    return { ok: false, error: (e.stderr || e.message || '').slice(0, 800) };
  } finally {
    try {
      rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 把测试文件强制重置回 baseCommit 后再应用 test_patch，防止 Agent 篡改测试骗分 */
export interface WorktreeSessionHandle {
  id: string;
  workspacePath: string;
  worktreePath: string;
  branch: string;
  contextDir: string;
}

/** 统一安全清理 worktree：保持 .git 只读先走原生完整性校验移除；失败再恢复权限兜底并 prune */
export function cleanupSessionWorktree(gw: GitWorkspace, s: WorktreeSessionHandle): void {
  try {
    gw.removeWorktree(s);
  } catch {
    /* 进入下方权限恢复兜底 */
  }
  if (existsSync(s.worktreePath) || existsSync(s.contextDir)) {
    try {
      chmodSync(join(s.worktreePath, '.git'), 0o644);
    } catch {
      /* ignore */
    }
    try {
      gw.removeWorktree(s);
    } catch {
      /* ignore */
    }
  }
  if (existsSync(s.contextDir) && /^cs_[a-z0-9]{8,32}$/.test(s.id)) {
    try {
      rmSync(s.contextDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* ignore */
    }
  }
  try {
    git(['-C', s.workspacePath, 'worktree', 'prune'], s.workspacePath, 30_000);
  } catch {
    /* ignore */
  }
}

export function applyAuthoritativeTestPatch(worktree: string, baseCommit: string, testPatch: string): { ok: boolean; error?: string } {
  for (const f of patchFilePaths(testPatch)) {
    try {
      git(['checkout', baseCommit, '--', f], worktree, 30_000);
    } catch {
      const abs = join(worktree, f);
      if (existsSync(abs)) rmSync(abs, { force: true });
    }
  }
  return applyPatchFile(worktree, testPatch, 'test-patch');
}

export function runPytest(worktree: string, testIds: string[], pythonExe: string, timeoutMs: number, extraFiles: string[] = []) {
  const junitFile = join(worktree, `.maharness-junit-${Date.now()}-${Math.floor(Math.random() * 1e6)}.xml`);
  const pathFiles = testIds
    .filter((id) => id.includes('::') || id.toLowerCase().endsWith('.py'))
    .map((id) => id.split('::')[0]!)
    .filter(Boolean);
  const extraValid = extraFiles.filter((f) => f.toLowerCase().endsWith('.py') && existsSync(join(worktree, f)));
  const files = [...new Set([...pathFiles, ...extraValid])];
  if (files.length === 0) {
    return {
      exitCode: 4,
      timedOut: false,
      junitXml: '',
      stdout: '',
      stderr: '未提取到可执行的 pytest 测试文件路径（短函数名且 test_patch 无 .py 文件），归为 infra_blocked',
      durationMs: 0,
    };
  }
  const pyPath = [worktree, join(worktree, 'src')].filter((p) => existsSync(p)).join(delimiter);
  const start = Date.now();
  const r = spawnSync(pythonExe, ['-m', 'pytest', ...files, `--junitxml=${junitFile}`, '-q', '-p', 'no:cacheprovider'], {
    cwd: worktree,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: pyPath, PYTHONDONTWRITEBYTECODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = r.stdout ?? '';
  const stderr = r.error ? `${r.error.message}\n${r.stderr ?? ''}` : (r.stderr ?? '');
  const exitCode: number | null = r.status;
  const timedOut = Boolean(r.error && /ETIMEDOUT|timed out/i.test(r.error.message || ''));
  let junitXml = '';
  if (existsSync(junitFile)) {
    try {
      junitXml = readFileSync(junitFile, 'utf8');
    } catch {
      /* ignore */
    }
  }
  try {
    rmSync(junitFile, { force: true });
  } catch {
    /* ignore */
  }
  return { exitCode, timedOut, junitXml, stdout, stderr, durationMs: Date.now() - start };
}

/**
 * 在独立 linked worktree 上执行一次 SWE-bench 判分（金标对照或 Agent 解）。
 * agentDiffPatch 为空且 isGold=true 时应用金标 patch；否则应用调用方给定的候选 patch（Agent 输出用 git diff 导出）。
 */
/** 统一测试执行与判分：Django/unittest 风格标签走 runtests.py（或 python -m unittest -v），其余走 pytest + JUnit XML */
export function runSweGrade(worktree: string, inst: SweInternalInstance, pythonExe: string, timeoutMs: number): SweGradeResult {
  const pyExe = resolvePythonExe(pythonExe);
  // 仅当 F2P 含 `method (mod.Class)` 括号格式时按 Django/unittest 标签清洗 docstring 碎片；
  // pytest 标签（含 ::/.py 路径，或纯函数名 `test_xxx`、含空格参数值参数化）保留原样，绝不可误删！
  const allRaw = [...inst.failToPass, ...inst.passToPass];
  const bracketCount = allRaw.filter((s) => /^\S+\s+\([\w.]+\)/.test(String(s).trim())).length;
  const pytestIdCount = allRaw.filter((s) => String(s).includes('::') || String(s).trim().toLowerCase().endsWith('.py')).length;
  const hasBracketLabel = bracketCount > 0 && bracketCount >= pytestIdCount;
  const cleanF2P = hasBracketLabel ? sanitizeDjangoLabels(inst.failToPass) : inst.failToPass.map((s) => String(s).trim()).filter(Boolean);
  const cleanP2P = hasBracketLabel ? sanitizeDjangoLabels(inst.passToPass) : inst.passToPass.map((s) => String(s).trim()).filter(Boolean);
  if (cleanF2P.length === 0) {
    // 安全底线：目标修复测试为空（例如上游标签全是 docstring 碎片）绝不可判 resolved，如实归 infra_blocked
    return {
      outcome: 'infra_blocked',
      reason: '上游 FAIL_TO_PASS 为空或清洗后无有效测试标签（疑似上游数据噪声），归为 infra_blocked 而非虚报通过',
      failToPassPassed: [],
      failToPassMissing: [],
      passToPassPassed: [],
      passToPassMissing: cleanP2P,
      testsExecuted: 0,
      exitCode: null,
      timedOut: false,
      durationMs: 0,
      stdoutTail: '',
      stderrTail: '',
    };
  }
  const hasRuntests = existsSync(join(worktree, 'tests', 'runtests.py'));
  if (isUnittestStyleLabels(cleanF2P)) {
    const all = [...new Set([...cleanF2P, ...cleanP2P])];
    const batches: string[][] = [];
    for (let i = 0; i < all.length; i += 25) batches.push(all.slice(i, i + 25));
    let out = '';
    let err = '';
    let exitCode = 0;
    let timedOut = false;
    const perBatchMs = Math.max(30_000, Math.floor(timeoutMs / Math.max(1, batches.length)));
    const runLabels = (labels: string[], ms: number) => {
      const dotted = labels.map(toDottedTestLabel);
      const args = hasRuntests
        ? [join(worktree, 'tests', 'runtests.py'), '--verbosity', '2', '--settings=test_sqlite', ...dotted]
        : ['-m', 'unittest', '-v', ...dotted];
      return spawnSync(pyExe, args, {
        cwd: worktree,
        timeout: ms,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONPATH: [worktree, join(worktree, 'src')].filter((p) => existsSync(p)).join(delimiter) },
      });
    };
    for (const b of batches) {
      const r = runLabels(b, perBatchMs);
      out += r.stdout ?? '';
      err += r.stderr ?? (r.error ? `\n${r.error.message}` : '');
      if (r.signal === 'SIGTERM' || (r.error && /ETIMEDOUT/i.test(r.error.message))) timedOut = true;
      // 若该批有目标标签未出现在测试进度输出中（常见于同批某个模块导入失败拖垮整批），
      // 自动对未命中标签逐个单独补跑隔离：真实环境缺依赖的仍如实归 infra_blocked，能跑的不被连坐。
      const batchMap = parseUnittestVerboseToIds(out + '\n' + err, b);
      const unseenInBatch = b.filter((x) => !batchMap.has(normalizeDjangoLabel(x)));
      if (unseenInBatch.length > 0 && b.length > 1 && !timedOut) {
        for (const singleLabel of unseenInBatch.slice(0, 20)) {
          const sr = runLabels([singleLabel], 45_000);
          out += sr.stdout ?? '';
          err += sr.stderr ?? (sr.error ? `\n${sr.error.message}` : '');
        }
      }
    }
    if (exitCode === 0 && err.includes('FAILED (')) exitCode = 1;
    const map = parseUnittestVerboseToIds(out + '\n' + err, all);
    return classifyUnittestResult(map, cleanF2P, cleanP2P, {
      exitCode,
      timedOut,
      durationMs: 0,
      stdout: out,
      stderr: err,
      patchApplyOk: true,
    });
  }
  const testPatchFiles = [...inst.testPatch.matchAll(/^\+\+\+ b\/([^\s]+\.py)\s*$/gm)].map((m) => m[1]!);
  const run = runPytest(worktree, [...cleanF2P, ...cleanP2P], pyExe, timeoutMs, testPatchFiles);
  return classifySweRun({
    patchApplyOk: true,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    junitXml: run.junitXml,
    stdout: run.stdout,
    stderr: run.stderr,
    failToPass: cleanF2P,
    passToPass: cleanP2P,
    durationMs: run.durationMs,
  });
}

export function evaluateInLinkedWorktree(
  inst: SweInternalInstance,
  candidatePatch: string,
  opts: WorktreeEnvOptions,
  hooks: {
    onBeforeGrade?: (worktreePath: string, ctx: { sessionId: string; branch: string; repoDir: string; contextDir: string }) => void;
  } = {},
): SweGradeResult {
  const started = Date.now();
  let gw: GitWorkspace | null = null;
  let session: WorktreeSessionHandle | null = null;
  try {
    mkdirSync(opts.codingRoot, { recursive: true });
    gw = new GitWorkspace(opts.codingRoot, join(opts.codingRoot, '.nohooks'));
    const repoDir = ensureRepoCache(inst.repo, opts);
    ensureCommit(repoDir, inst.baseCommit);
    const hex = createHash('sha1').update(`${inst.instanceId}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
    const sessionId = `cs_${hex}`;
    const branch = `swe-bench-${hex}`;
    const { worktreePath, contextDir } = gw.createWorktree(repoDir, sessionId, branch, inst.baseCommit);
    session = { id: sessionId, workspacePath: repoDir, worktreePath, branch, contextDir };
    hooks.onBeforeGrade?.(worktreePath, { sessionId, branch, repoDir, contextDir });
    const codeApply = applyPatchFile(worktreePath, candidatePatch, 'candidate');
    if (!codeApply.ok) {
      return { ...infraBlockedGrade(`候选代码补丁无法干净应用：${codeApply.error}`), durationMs: Date.now() - started };
    }
    const testApply = applyAuthoritativeTestPatch(worktreePath, inst.baseCommit, inst.testPatch);
    if (!testApply.ok) {
      return classifySweRun({
        patchApplyOk: false,
        patchApplyError: testApply.error,
        exitCode: null,
        timedOut: false,
        junitXml: '',
        stdout: '',
        stderr: '',
        failToPass: inst.failToPass,
        passToPass: inst.passToPass,
        durationMs: Date.now() - started,
      });
    }
    const graded = runSweGrade(worktreePath, inst, resolvePythonExe(opts.pythonExe), opts.testTimeoutMs ?? 180_000);
    return { ...graded, durationMs: Date.now() - started };
  } catch (err) {
    return infraBlockedGrade(`worktree/仓库准备失败（infra_blocked）：${(err as Error).message.slice(0, 600)}`);
  } finally {
    if (gw && session) cleanupSessionWorktree(gw, session);
  }
}
