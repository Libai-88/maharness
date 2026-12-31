import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PatchCheckpointGuard } from '../edit-guard';
import { scanTestFailures } from '../test-feedback';

const roots: string[] = [];

after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function setupRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mh-edit-guard-'));
  roots.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.name', 'test']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(dir, 'app.py'), 'x = 1\n', 'utf8');
  git(['add', 'app.py']);
  git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init']);
  return dir;
}

function failureOutput(names: string[]): string {
  const failed = names.map((n) => `FAILED tests/test_app.py::${n} - AssertionError: still wrong`).join('\n');
  return [
    '=================================== FAILURES ===================================',
    '    def test_x():',
    '>       assert solve() == 2',
    'E       AssertionError: assert 1 == 2',
    failed,
    `${names.length} failed in 0.10s`,
  ].join('\n');
}

function edit(dir: string, content: string): void {
  writeFileSync(join(dir, 'app.py'), content, 'utf8');
}

describe('scanTestFailures', () => {
  it('抽取标准化的失败用例标识与摘要', () => {
    const scan = scanTestFailures(failureOutput(['test_x', 'test_y']));
    assert.deepEqual(scan.failures, ['tests/test_app.py::test_x', 'tests/test_app.py::test_y']);
    assert.ok(scan.digest?.includes('失败用例（2）'));
  });

  it('unittest 的 FAIL: 行归一为用例名', () => {
    const out = ['FAIL: test_add (tests.test_calc.CalcTest)', 'AssertionError: 3 != 4'].join('\n');
    const scan = scanTestFailures(out);
    assert.deepEqual(scan.failures, ['test_add']);
  });
});

describe('PatchCheckpointGuard', () => {
  it('连续 3 次测试未改善后回滚到最近检查点', () => {
    const dir = setupRepo();
    const guard = new PatchCheckpointGuard({ worktreePath: dir, maxStagnantTests: 3, maxPatchBytes: 200_000 });
    edit(dir, 'x = 2\n');
    guard.noteEdit('app.py');
    const first = guard.observeShellOutput(failureOutput(['test_x']));
    assert.equal(first.rollbackNote, null);
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 2\n');

    for (const value of [3, 4]) {
      edit(dir, `x = ${value}\n`);
      guard.noteEdit('app.py');
      const obs = guard.observeShellOutput(failureOutput(['test_x']));
      assert.equal(obs.rollbackNote, null);
    }
    edit(dir, 'x = 5\n');
    guard.noteEdit('app.py');
    const rolled = guard.observeShellOutput(failureOutput(['test_x']));
    assert.match(rolled.rollbackNote ?? '', /回滚到最近一次更优的测试检查点/);
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 2\n');
  });

  it('失败用例数减少时更新检查点，之后停滞回滚到该较优状态', () => {
    const dir = setupRepo();
    const guard = new PatchCheckpointGuard({ worktreePath: dir, maxStagnantTests: 2, maxPatchBytes: 200_000 });
    edit(dir, 'x = 2\n');
    guard.noteEdit('app.py');
    guard.observeShellOutput(failureOutput(['test_x', 'test_y']));
    edit(dir, 'x = 3\n');
    guard.noteEdit('app.py');
    const improved = guard.observeShellOutput(failureOutput(['test_x']));
    assert.equal(improved.rollbackNote, null);
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 3\n');

    for (const value of [4, 5]) {
      edit(dir, `x = ${value}\n`);
      guard.noteEdit('app.py');
      guard.observeShellOutput(failureOutput(['test_x']));
    }
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 3\n');
  });

  it('没有新编辑时重复跑同一失败测试不会触发回滚', () => {
    const dir = setupRepo();
    const guard = new PatchCheckpointGuard({ worktreePath: dir, maxStagnantTests: 1, maxPatchBytes: 200_000 });
    edit(dir, 'x = 2\n');
    guard.noteEdit('app.py');
    guard.observeShellOutput(failureOutput(['test_x']));
    for (let i = 0; i < 3; i += 1) {
      const obs = guard.observeShellOutput(failureOutput(['test_x']));
      assert.equal(obs.rollbackNote, null);
    }
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 2\n');
  });

  it('干净基线连续失败且无更优检查点时只提示换假设，不清空已有修改', () => {
    const dir = setupRepo();
    const guard = new PatchCheckpointGuard({ worktreePath: dir, maxStagnantTests: 3, maxPatchBytes: 200_000 });
    guard.observeShellOutput(failureOutput(['test_x']));
    let lastNote: string | null = null;
    for (const value of [2, 3, 4]) {
      edit(dir, `x = ${value}\n`);
      guard.noteEdit('app.py');
      lastNote = guard.observeShellOutput(failureOutput(['test_x'])).rollbackNote;
    }
    assert.match(lastNote ?? '', /还没有可证明更优的补丁检查点可回滚/);
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 4\n');
  });

  it('超大脏补丁在首次失败测试时立即回滚基线', () => {
    const dir = setupRepo();
    const guard = new PatchCheckpointGuard({ worktreePath: dir, maxStagnantTests: 3, maxPatchBytes: 1024 });
    edit(dir, `x = 2\n# ${'a'.repeat(4000)}\n`);
    guard.noteEdit('app.py');
    const obs = guard.observeShellOutput(failureOutput(['test_x']));
    assert.match(obs.rollbackNote ?? '', /超过 1024 字节预算|字节（上限 1024）/);
    assert.equal(readFileSync(join(dir, 'app.py'), 'utf8'), 'x = 1\n');
  });
});
