import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickRelatedTestFiles, runMinimalTestGate } from '../minimal-test-gate';
import { resolvePythonExe } from '../workspace';

const roots: string[] = [];
const python = resolvePythonExe('');

after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function pythonReady(withPytest = false): boolean {
  const args = withPytest ? ['-c', 'import pytest'] : ['-c', 'import sys'];
  return spawnSync(python, args, { encoding: 'utf8' }).status === 0;
}

function setupRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mh-min-gate-'));
  roots.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.name', 'test']);
  git(['config', 'user.email', 'test@example.com']);
  git(['add', '.']);
  git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init']);
  return dir;
}

describe('pickRelatedTestFiles', () => {
  it('优先选同名 test_<stem>.py 并忽略无关测试', () => {
    const picked = pickRelatedTestFiles(['src/calc.py'], ['src/calc.py', 'tests/test_calc.py', 'tests/test_other.py']);
    assert.deepEqual(picked, ['tests/test_calc.py']);
  });

  it('Django tests/<app>/tests.py 按 app 目录名匹配源文件', () => {
    const picked = pickRelatedTestFiles(
      ['django/db/models/expressions.py'],
      ['django/db/models/expressions.py', 'tests/expressions/tests.py', 'tests/model_fields/tests.py'],
    );
    assert.deepEqual(picked, ['tests/expressions/tests.py']);
  });

  it('最多返回两个最相关测试文件并排除测试文件自身', () => {
    const picked = pickRelatedTestFiles(
      ['src/calc.py', 'tests/test_calc.py'],
      ['src/calc.py', 'tests/test_calc.py', 'tests/test_calc_extra.py', 'tests/test_calc_more.py'],
    );
    assert.equal(picked.length, 2);
    assert.ok(picked.includes('tests/test_calc.py'));
  });
});

describe('runMinimalTestGate', () => {
  it('语法错误由 py_compile 硬门禁直接拦截', (t) => {
    if (!pythonReady()) return t.skip('本机无可用 Python');
    const dir = setupRepo({ 'src/calc.py': 'def broken(:\n' });
    const result = runMinimalTestGate(dir, ['src/calc.py'], python, 20_000);
    assert.equal(result.kind, 'compile');
    assert.equal(result.passed, false);
    assert.notEqual(result.exitCode, 0);
  });

  it('语法通过后自动运行最近 pytest 文件：通过/失败均返回真实结果', (t) => {
    if (!pythonReady(true)) return t.skip('本机 Python 未安装 pytest');
    const dir = setupRepo({
      'src/calc.py': 'def add(a, b):\n    return a + b\n',
      'tests/test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 1) == 2\n',
    });
    const ok = runMinimalTestGate(dir, ['src/calc.py'], python, 30_000);
    assert.equal(ok.kind, 'pytest');
    assert.equal(ok.passed, true, ok.output);
    writeFileSync(join(dir, 'src/calc.py'), 'def add(a, b):\n    return a + b + 1\n', 'utf8');
    const bad = runMinimalTestGate(dir, ['src/calc.py'], python, 30_000);
    assert.equal(bad.kind, 'pytest');
    assert.equal(bad.passed, false);
    assert.match(bad.output, /FAILED|failed/i);
  });

  it('找不到同名测试时保留语法门禁兜底并放行', (t) => {
    if (!pythonReady()) return t.skip('本机无可用 Python');
    const dir = setupRepo({ 'src/solo.py': 'value = 1\n' });
    const result = runMinimalTestGate(dir, ['src/solo.py'], python, 20_000);
    assert.equal(result.kind, 'compile');
    assert.equal(result.passed, true, result.output);
  });
});
