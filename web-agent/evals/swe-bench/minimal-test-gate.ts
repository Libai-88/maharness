/**
 * 最小测试子集硬门禁（Wave 6.7 Slice 3 收尾）。
 *
 * 不再只靠 prompt 提醒模型跑测试：当 Agent 准备带着已修改的工作树收尾时，
 * runner 会同步执行一条确定性命令门禁：
 *   1. 对本次编辑过的 Python 文件做 py_compile 语法门禁；
 *   2. 用 git ls-files 找与编辑文件同名的最近测试文件，执行最窄测试
 *      （pytest 仓库直接跑该文件；Django 仓库走 tests/runtests.py 对应 app 标签）。
 * 门禁失败会把真实输出回喂模型继续修；找不到同名测试时仍保留语法门禁作为兜底，不误伤不同仓库布局。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface MinimalTestGateResult {
  command: string;
  exitCode: number | null;
  passed: boolean;
  output: string;
  kind: 'compile' | 'pytest' | 'django-runtests' | 'clean-diff';
}

function toPosix(file: string): string {
  return file.replaceAll('\\', '/').replace(/^\.\//, '');
}

function isTestPath(file: string): boolean {
  const p = toPosix(file);
  const base = p.split('/').pop() ?? '';
  return /(^|\/)(tests?|test_?suite)\//i.test(p) || /^test_.*\.py$/i.test(base) || /_test\.py$/i.test(base) || base === 'tests.py';
}

function baseStem(file: string): string {
  const p = toPosix(file);
  const base = p.split('/').pop() ?? p;
  if (base === '__init__.py') return p.split('/').slice(-2, -1)[0] ?? '';
  return base
    .replace(/\.py$/i, '')
    .replace(/^test_/i, '')
    .replace(/_test$/i, '');
}

/** 纯函数：从仓库 tracked 文件里挑选与编辑源文件最相关的最小测试文件（最多 2 个）。 */
export function pickRelatedTestFiles(editedFiles: string[], trackedFiles: string[]): string[] {
  const tests = trackedFiles.map(toPosix).filter((f) => f.toLowerCase().endsWith('.py') && isTestPath(f));
  if (tests.length === 0) return [];
  const rank = new Map<string, number>();
  const add = (file: string, score: number) => {
    const prev = rank.get(file);
    if (prev === undefined || score < prev) rank.set(file, score);
  };
  for (const raw of editedFiles) {
    const edited = toPosix(raw);
    if (!edited.toLowerCase().endsWith('.py') || isTestPath(edited)) continue;
    const stem = baseStem(edited);
    if (!stem) continue;
    const editedDir = edited.includes('/') ? edited.slice(0, edited.lastIndexOf('/')) : '';
    const topPkg = edited.split('/')[0] ?? '';
    for (const testFile of tests) {
      const testBase = (testFile.split('/').pop() ?? '').toLowerCase();
      const exact =
        testBase === `test_${stem.toLowerCase()}.py` ||
        testBase === `${stem.toLowerCase()}_test.py` ||
        testBase === 'tests.py' ||
        testBase === 'test.py';
      const mentionsStem = testBase.includes(`_${stem.toLowerCase()}`) || testBase.includes(`${stem.toLowerCase()}_`);
      const sharedTestDir = editedDir && testFile.startsWith(`${editedDir}/`);
      if (testBase === 'tests.py' || testBase === 'test.py') {
        // Django 等布局：tests/<app>/tests.py，要求 app 目录名与源文件名/所在模块同名。
        const parts = testFile.split('/');
        const appDir = parts.length >= 2 ? (parts[parts.length - 2] ?? '') : '';
        if (
          appDir.toLowerCase() === stem.toLowerCase() ||
          (editedDir && appDir.toLowerCase() === (editedDir.split('/').pop() ?? '').toLowerCase())
        ) {
          add(testFile, 1);
        }
        continue;
      }
      if (!exact && !mentionsStem && !(sharedTestDir && testBase.startsWith('test_'))) continue;
      const sameTop = topPkg && testFile.startsWith(`${topPkg}/`);
      const score = exact ? 0 : mentionsStem ? 1 : sharedTestDir ? 2 : 3;
      if (sameTop || score <= 2) add(testFile, score);
    }
  }
  return [...rank.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([file]) => file);
}

function tailText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
}

function runCommand(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  modelLabel: string,
): { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean } {
  const env = {
    ...process.env,
    PYTHONPATH: [cwd, join(cwd, 'src')].filter((p) => existsSync(p)).join(delimiter),
    PYTHONDONTWRITEBYTECODE: '1',
  };
  const r = spawnSync(bin, args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const timedOut = Boolean(r.error && /ETIMEDOUT|timed out/i.test(r.error.message || ''));
  const stderr = r.error ? `${r.error.message}${r.stderr ? `\n${r.stderr}` : ''}` : (r.stderr ?? '');
  void modelLabel;
  return { exitCode: r.status, stdout: r.stdout ?? '', stderr, timedOut };
}

/** 执行一次最小测试子集硬门禁（同步、限时、确定性）。 */
export function runMinimalTestGate(worktree: string, editedFiles: string[], pythonExe: string, timeoutMs = 60_000): MinimalTestGateResult {
  const pyFiles = [
    ...new Set(editedFiles.map(toPosix).filter((f) => f.toLowerCase().endsWith('.py') && !isTestPath(f) && existsSync(join(worktree, f)))),
  ];
  if (pyFiles.length === 0) {
    const r = runCommand('git', ['diff', '--check'], worktree, Math.min(15_000, timeoutMs), 'git diff --check');
    return {
      command: 'git diff --check',
      exitCode: r.exitCode,
      passed: r.exitCode === 0,
      output: tailText([r.stdout, r.stderr].filter(Boolean).join('\n') || (r.exitCode === 0 ? '工作树无空白错误' : ''), 2400),
      kind: 'clean-diff',
    };
  }
  const compile = runCommand(pythonExe, ['-m', 'py_compile', ...pyFiles], worktree, Math.min(30_000, timeoutMs), 'py_compile');
  if (compile.exitCode !== 0) {
    return {
      command: `${pythonExe} -m py_compile ${pyFiles.join(' ')}`,
      exitCode: compile.exitCode,
      passed: false,
      output: tailText([compile.stdout, compile.stderr].filter(Boolean).join('\n'), 2400),
      kind: 'compile',
    };
  }
  let tracked: string[] = [];
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: worktree, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    tracked = [];
  }
  const related = pickRelatedTestFiles(pyFiles, tracked);
  if (related.length === 0) {
    return {
      command: `${pythonExe} -m py_compile ${pyFiles.join(' ')}`,
      exitCode: 0,
      passed: true,
      output: '语法门禁通过；仓库中未找到与本次编辑文件同名的测试文件，保留语法门禁兜底。',
      kind: 'compile',
    };
  }
  const hasDjangoRunner = existsSync(join(worktree, 'tests', 'runtests.py')) && pyFiles.some((f) => f.startsWith('django/'));
  if (hasDjangoRunner) {
    const first = related[0] ?? '';
    const app = first.split('/').slice(1, -1).join('.') || first.replace(/^tests\//, '').replace(/\.py$/, '');
    const label = app.split('.')[0] || app;
    const args = [join(worktree, 'tests', 'runtests.py'), '--settings=test_sqlite', '--verbosity', '1', label];
    const r = runCommand(pythonExe, args, worktree, timeoutMs, 'django runtests');
    return {
      command: `${pythonExe} tests/runtests.py --settings=test_sqlite --verbosity 1 ${label}`,
      exitCode: r.exitCode,
      passed: r.exitCode === 0 && !r.timedOut,
      output: tailText([r.stdout, r.stderr].filter(Boolean).join('\n'), 2400),
      kind: 'django-runtests',
    };
  }
  const args = ['-m', 'pytest', ...related, '-q', '-x', '--maxfail=1', '-p', 'no:cacheprovider'];
  const r = runCommand(pythonExe, args, worktree, timeoutMs, 'pytest');
  return {
    command: `${pythonExe} ${args.join(' ')}`,
    exitCode: r.exitCode,
    passed: r.exitCode === 0 && !r.timedOut,
    output: tailText([r.stdout, r.stderr].filter(Boolean).join('\n'), 2400),
    kind: 'pytest',
  };
}
