import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classifySweRun, junitMatchesNodeId, parseJUnitXml, summarizeSwe } from '../grader';
import { loadSweDataset, sampleSweStratified, toPublicTask, toSampleEntry } from '../sample';
import { evaluateInLinkedWorktree, resolvePythonExe, runSweGrade } from '../workspace';
import {
  classifyUnittestResult,
  isUnittestStyleLabels,
  parseUnittestVerboseToIds,
  sanitizeDjangoLabels,
  toDottedTestLabel,
} from '../django-runner';

const DATA_PATH = existsSync('D:/Temp') ? 'D:/Temp/swe-bench-verified-all.json' : join(tmpdir(), 'swe-bench-verified-all.json');

function tinyRaw(id: string, repo: string, diff: string): Record<string, unknown> {
  return {
    instance_id: id,
    repo,
    base_commit: 'abc',
    environment_setup_commit: 'abc',
    difficulty: diff,
    problem_statement: `fix ${id}`,
    hints_text: '',
    patch: 'diff --git a/src.py b/src.py\n+pass\n',
    test_patch: 'diff --git a/test.py b/test.py\n+assert True\n',
    FAIL_TO_PASS: JSON.stringify(['test.py::test_ok']),
    PASS_TO_PASS: JSON.stringify([]),
  };
}

test('SWE-bench 抽样器：固定 seed 跨调用完全一致，30 题精确覆盖全部 12 个 repo 且难度分层', () => {
  if (!existsSync(DATA_PATH)) return;
  const ds = loadSweDataset(DATA_PATH);
  const a = sampleSweStratified(ds, { size: 30, seed: 20261230 });
  const b = sampleSweStratified(ds, { size: 30, seed: 20261230 });
  assert.equal(a.length, 30);
  assert.deepEqual(
    a.map((x) => x.instanceId),
    b.map((x) => x.instanceId),
    '同 seed 必须严格确定性',
  );
  assert.equal(new Set(a.map((x) => x.instanceId)).size, 30, '无重复 instance_id');
  assert.equal(new Set(a.map((x) => x.repo)).size, 12, '12 个仓库全覆盖（含 flask/seaborn 稀有仓库）');
  for (const diff of ['<15 min fix', '15 min - 1 hour', '1-4 hours']) {
    assert.ok(
      a.some((x) => x.difficulty === diff),
      `包含难度层 ${diff}`,
    );
  }
  const goldMarker = a[0]!.patch;
  for (const inst of a) {
    const pub = toSampleEntry(inst) as unknown as Record<string, unknown>;
    const task = toPublicTask(inst) as unknown as Record<string, unknown>;
    assert.equal('patch' in pub || 'patch' in task, false);
    assert.equal('testPatch' in pub || 'testPatch' in task, false);
    assert.ok(!JSON.stringify(task).includes(goldMarker.slice(0, 20)), '公开任务绝不夹带金标补丁内容');
  }
});

test('SWE-bench 抽样器：size 不超过池规模时精确抽满，小仓库配额不超容量导致漏题', () => {
  const raw = [
    tinyRaw('a__a-1', 'a', '<15 min fix'),
    tinyRaw('b__b-1', 'b', '<15 min fix'),
    tinyRaw('c__c-1', 'c', '<15 min fix'),
    ...Array.from({ length: 9 }, (_, i) => tinyRaw(`d__d-${i + 1}`, 'd', '<15 min fix')),
  ];
  for (let size = 1; size <= raw.length; size += 1) {
    const picked = sampleSweStratified(raw, { size, seed: 20261230 });
    assert.equal(picked.length, size, `size=${size} 应精确抽满`);
    assert.equal(new Set(picked.map((x) => x.instanceId)).size, size, '不得重复');
  }
  const full = sampleSweStratified(raw, { size: 12, seed: 20261230 });
  assert.deepEqual([...new Set(full.map((x) => x.repo))].sort(), ['a', 'b', 'c', 'd']);
});

test('JUnit XML 解析与 nodeid 匹配：兼容参数化 [param]、类方法与失败/跳过状态', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" tests="4">
    <testcase classname="pkg.tests.test_a" name="test_ok" time="0.01"></testcase>
    <testcase classname="pkg.tests.test_a" name="test_param[a-1]" time="0.01"><failure message="assert 1==2">x</failure></testcase>
    <testcase classname="pkg.tests.test_b.TestCls" name="test_method" time="0.01"><error message="boom"/></testcase>
    <testcase classname="pkg.tests.test_a" name="test_skip" time="0.01"><skipped type="pytest.skip"/></testcase>
  </testsuite></testsuites>`;
  const cases = parseJUnitXml(xml);
  assert.equal(cases.length, 4);
  assert.equal(cases[0]!.status, 'passed');
  assert.equal(cases[1]!.status, 'failed');
  assert.equal(cases[2]!.status, 'error');
  assert.equal(cases[3]!.status, 'skipped');
  assert.equal(junitMatchesNodeId(cases[1]!, 'pkg/tests/test_a.py::test_param[a-1]'), true);
  assert.equal(junitMatchesNodeId(cases[2]!, 'pkg/tests/test_b.py::TestCls::test_method'), true);
  assert.equal(junitMatchesNodeId(cases[0]!, 'pkg/tests/test_a.py::test_other'), false);
});

test('三态分类：resolved / failed / infra_blocked 严格区分环境与真实测试失败', () => {
  const base = {
    patchApplyOk: true,
    exitCode: 0,
    timedOut: false,
    stdout: '',
    stderr: '',
    failToPass: ['t.py::test_fix'],
    passToPass: ['t.py::test_old'],
    durationMs: 10,
  };
  const okXml = `<testsuite><testcase classname="t" name="test_fix"/><testcase classname="t" name="test_old"/></testsuite>`;
  assert.equal(classifySweRun({ ...base, junitXml: okXml }).outcome, 'resolved');
  const badXml = `<testsuite><testcase classname="t" name="test_fix"><failure/></testcase><testcase classname="t" name="test_old"/></testsuite>`;
  const failRes = classifySweRun({ ...base, junitXml: badXml, exitCode: 1 });
  assert.equal(failRes.outcome, 'failed');
  assert.deepEqual(failRes.failToPassMissing, ['t.py::test_fix']);
  assert.equal(
    classifySweRun({ ...base, junitXml: '', exitCode: 2, stderr: 'ModuleNotFoundError: No module named foo' }).outcome,
    'infra_blocked',
  );
  assert.equal(classifySweRun({ ...base, junitXml: okXml, timedOut: true }).outcome, 'infra_blocked');
  assert.equal(classifySweRun({ ...base, junitXml: okXml, patchApplyOk: false }).outcome, 'infra_blocked');
});

test('双通过率口径：全抽样分母与剔除 infra_blocked 子集分母严格分开', () => {
  const rows = [
    ...Array.from({ length: 3 }, () => ({ repo: 'r', outcome: 'resolved' as const, goldOutcome: 'resolved' as const })),
    ...Array.from({ length: 2 }, () => ({ repo: 'r', outcome: 'failed' as const, goldOutcome: 'resolved' as const })),
    ...Array.from({ length: 5 }, () => ({ repo: 'r', outcome: 'infra_blocked' as const, goldOutcome: 'infra_blocked' as const })),
  ];
  const s = summarizeSwe(rows);
  assert.equal(s.resolveRateAll, 0.3);
  assert.equal(s.resolveRateExcludingInfra, 0.6);
  assert.equal(s.goldRunnableCount, 5);
  assert.equal(s.resolveRateOnGoldRunnable, 0.6);
});

test('端到端集成（本地临时 git 仓库 + 项目原生 GitWorkspace worktree + 真实 Python pytest）：金标补丁判 resolved，空解判 failed，事后无 worktree 残留', () => {
  const pythonExe = resolvePythonExe();
  const pytestCheck = (() => {
    try {
      execFileSync(pythonExe, ['-m', 'pytest', '--version'], { encoding: 'utf8' });
      return true;
    } catch {
      return false;
    }
  })();
  if (!pytestCheck) return;
  const base = mkdtempSync(join(tmpdir(), 'swe-it-'));
  const cacheRoot = join(base, 'repo-cache');
  const repoDir = join(cacheRoot, 'local__calc');
  const codingRoot = join(base, 'worktrees');
  const g = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  try {
    mkdirSync(repoDir, { recursive: true });
    g(['init', '-b', 'main'], repoDir);
    g(['config', 'user.email', 'swe@example.com'], repoDir);
    g(['config', 'user.name', 'swe-test'], repoDir);
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src/calc.py'), 'def add(a, b):\n    return a - b\n', 'utf8');
    writeFileSync(join(repoDir, 'conftest.py'), '', 'utf8');
    g(['add', '.'], repoDir);
    g(['commit', '-m', 'init'], repoDir);
    const baseSha = g(['rev-parse', 'HEAD'], repoDir).trim();
    const patch = [
      'diff --git a/src/calc.py b/src/calc.py',
      '--- a/src/calc.py',
      '+++ b/src/calc.py',
      '@@ -1,2 +1,2 @@',
      ' def add(a, b):',
      '-    return a - b',
      '+    return a + b',
      '',
    ].join('\n');
    const testPatch = [
      'diff --git a/test_calc.py b/test_calc.py',
      '--- /dev/null',
      '+++ b/test_calc.py',
      '@@ -0,0 +1,4 @@',
      '+from src.calc import add',
      '+',
      '+def test_add_fix():',
      '+    assert add(2, 3) == 5',
      '',
    ].join('\n');
    const inst = {
      instanceId: 'local__calc-1',
      repo: 'local/calc',
      baseCommit: baseSha,
      environmentSetupCommit: baseSha,
      difficulty: '<15 min fix',
      problemStatement: 'add is wrong',
      hintsText: '',
      patch,
      testPatch,
      failToPass: ['test_calc.py::test_add_fix'],
      passToPass: [],
      stratumKey: 'local/calc|<15 min fix',
    };
    const opts = { cacheRoot, codingRoot, pythonExe, testTimeoutMs: 60_000 };
    const good = evaluateInLinkedWorktree(inst, patch, opts);
    assert.equal(
      good.outcome,
      'resolved',
      `金标补丁应 resolved，实际 ${good.outcome}: ${good.reason}\n${good.stderrTail}\n${good.stdoutTail}`,
    );
    const empty = evaluateInLinkedWorktree(inst, '', opts);
    assert.equal(empty.outcome, 'failed', `空解应判 failed 而非 infra_blocked，实际 ${empty.outcome}: ${empty.reason}`);
    const leftovers = existsSync(codingRoot) ? readdirSync(codingRoot).filter((n) => n.startsWith('cs_')) : [];
    assert.deepEqual(leftovers, [], '评测后不得残留 worktree 会话目录');
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Django/unittest 标签解析：对齐实测 runtests.py --verbosity 2 输出格式，严格判 resolved/failed/infra_blocked', () => {
  const f2p = ['test_union_with_values (queries.test_qs_combinators.QuerySetSetOperationTests)'];
  assert.equal(isUnittestStyleLabels(f2p), true);
  assert.equal(isUnittestStyleLabels(['pkg/tests/test_a.py::test_x']), false);
  assert.equal(toDottedTestLabel(f2p[0]!), 'queries.test_qs_combinators.QuerySetSetOperationTests.test_union_with_values');
  const realOut = [
    "Testing against Django installed in 'D:\\Temp\\django\\django'",
    'Importing application queries',
    "Creating test database for alias 'default'...",
    'test_union_with_values (queries.test_qs_combinators.QuerySetSetOperationTests.test_union_with_values) ... ok',
    '',
    '----------------------------------------------------------------------',
    'Ran 1 test in 0.003s',
    '',
    'OK',
  ].join('\n');
  const map = parseUnittestVerboseToIds(realOut, f2p);
  assert.equal(map.get(f2p[0]!), 'passed');
  const r = classifyUnittestResult(map, f2p, [], {
    exitCode: 0,
    timedOut: false,
    durationMs: 10,
    stdout: realOut,
    stderr: '',
    patchApplyOk: true,
  });
  assert.equal(r.outcome, 'resolved');
  const failMap = parseUnittestVerboseToIds(realOut.replace('... ok', '... FAIL'), f2p);
  assert.equal(
    classifyUnittestResult(failMap, f2p, [], {
      exitCode: 1,
      timedOut: false,
      durationMs: 10,
      stdout: realOut,
      stderr: '',
      patchApplyOk: true,
    }).outcome,
    'failed',
  );
  const envOut = "ModuleNotFoundError: No module named 'pytz'\nRan 0 tests in 0.001s";
  const envMap = parseUnittestVerboseToIds(envOut, f2p);
  assert.equal(
    classifyUnittestResult(envMap, f2p, [], {
      exitCode: 1,
      timedOut: false,
      durationMs: 10,
      stdout: '',
      stderr: envOut,
      patchApplyOk: true,
    }).outcome,
    'infra_blocked',
  );
});

void tinyRaw;

test('Django verbose 多行 docstring 输出与带 docstring 尾巴的原始标签规范化解析', () => {
  const f2pRaw = ['test_extract_year_exact_lookup (db_functions.datetime.test_extract_trunc.DateFunctionTests)'];
  const f2pWithDoc = [
    'test_extract_year_exact_lookup (db_functions.datetime.test_extract_trunc.DateFunctionTests) Extract year uses BETWEEN',
  ];
  assert.equal(isUnittestStyleLabels(f2pWithDoc), true);
  assert.equal(
    toDottedTestLabel(f2pWithDoc[0]!),
    'db_functions.datetime.test_extract_trunc.DateFunctionTests.test_extract_year_exact_lookup',
  );
  const out = [
    'Creating test database...',
    'test_extract_year_exact_lookup (db_functions.datetime.test_extract_trunc.DateFunctionTests.test_extract_year_exact_lookup)',
    'Extract year uses a BETWEEN filter to compare the year to allow indexes ... ok',
    'test_other (m.C.test_other) ... ok',
    '',
    'Ran 2 tests in 0.01s',
    'OK',
  ].join('\n');
  const map = parseUnittestVerboseToIds(out, [...f2pRaw, ...f2pWithDoc]);
  assert.equal(map.get(f2pRaw[0]!) || map.get(f2pWithDoc[0]!), 'passed');
  const r = classifyUnittestResult(map, f2pWithDoc, [], {
    exitCode: 0,
    timedOut: false,
    durationMs: 12,
    stdout: '',
    stderr: out,
    patchApplyOk: true,
  });
  assert.equal(r.outcome, 'resolved');
});

test('sanitizeDjangoLabels 剔除上游数组里混入的 docstring 英文碎片且不误伤合法标签', () => {
  const dirty = [
    'test_a (backends.base.test_creation.TestDbCreationTests)',
    'The django_migrations table is not created if there are no migrations',
    'queries.tests.ExcludeTests.test_subquery_exclude_outerref',
    'If the current state satisfies the given target, do nothing.',
  ];
  assert.deepEqual(sanitizeDjangoLabels(dirty), [
    'test_a (backends.base.test_creation.TestDbCreationTests)',
    'queries.tests.ExcludeTests.test_subquery_exclude_outerref',
  ]);
});

test('runSweGrade 安全底线：清洗后 failToPass 为空时严格判 infra_blocked，绝不虚报 resolved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swe-empty-f2p-'));
  try {
    const inst = {
      instanceId: 'django__django-15280',
      repo: 'django/django',
      baseCommit: 'abc',
      difficulty: 'medium',
      problemStatement: '',
      hintsText: '',
      patch: '',
      testPatch: '',
      failToPass: ['The prefetched relationship is used rather than populating the reverse'],
      passToPass: ['test_real (queries.tests.ExistsSql)'],
    };
    const r = runSweGrade(dir, inst, 'nonexistent-python.exe', 5000);
    assert.equal(r.outcome, 'infra_blocked');
    assert.match(r.reason, /FAIL_TO_PASS 为空/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pytest 分支标签保留：纯函数名（sympy）与含空格参数化 nodeid 不被误删，junitMatchesNodeId 精确匹配短函数名', () => {
  assert.equal(
    junitMatchesNodeId(
      { name: 'test_issue_11617', classname: 'sympy.core.tests.test_basic', file: 'sympy/core/tests/test_basic.py', status: 'passed' },
      'test_issue_11617',
    ),
    true,
  );
  assert.equal(
    junitMatchesNodeId(
      {
        name: 'test_issue_11617_other',
        classname: 'sympy.core.tests.test_basic',
        file: 'sympy/core/tests/test_basic.py',
        status: 'passed',
      },
      'test_issue_11617',
    ),
    false,
  );
  // 与端到端集成测试一致：仅在有真实可用 pytest 解释器时执行子进程判分（纯标签匹配断言在上面已强制执行）
  const pytestPython = [resolvePythonExe(), 'python3', 'python'].find((exe) => {
    try {
      execFileSync(exe, ['-m', 'pytest', '--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return true;
    } catch {
      return false;
    }
  });
  if (!pytestPython) return;
  const dir = mkdtempSync(join(tmpdir(), 'swe-bare-fn-'));
  try {
    writeFileSync(join(dir, 'test_demo.py'), 'def test_short_name():\n    assert True\n');
    const inst = {
      instanceId: 'sympy__test',
      repo: 'sympy/sympy',
      baseCommit: 'abc',
      difficulty: 'medium',
      problemStatement: '',
      hintsText: '',
      patch: '',
      testPatch: '+++ b/test_demo.py\n',
      failToPass: ['test_short_name'],
      passToPass: ['test_param[(x, y)]'],
    };
    const r = runSweGrade(dir, inst, pytestPython, 30000);
    // 真实 pytest 运行：短函数名 test_short_name 通过，而 P2P test_param 不存在（未过） => failed，绝不可是 infra 或 resolved
    assert.equal(r.outcome, 'failed');
    assert.deepEqual(r.failToPassPassed, ['test_short_name']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
