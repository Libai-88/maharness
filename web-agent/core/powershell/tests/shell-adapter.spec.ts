import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommandBudget, clampOutputBudget, detectShellAdapter } from '../shell-adapter';

describe('跨平台本机 shell 适配与命令预算', () => {
  test('Windows 自动优先 PowerShell，缺失时退化 cmd / Git Bash；显式选择不越界', () => {
    const ps = detectShellAdapter({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      fileExists: (path) => path.endsWith('powershell.exe'),
    });
    assert.equal(ps?.id, 'powershell');
    assert.deepEqual(ps?.args('Get-Date'), ['-NoProfile', '-NonInteractive', '-Command', 'Get-Date']);
    const cmd = detectShellAdapter({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      fileExists: (path) => path.endsWith('cmd.exe'),
    });
    assert.equal(cmd?.id, 'cmd');
    assert.match(cmd?.wrap?.('echo hi') ?? '', /chcp 65001/);
    const bash = detectShellAdapter({
      platform: 'win32',
      env: { MAHARNESS_BASH_PATH: 'D:\\Git\\bin\\bash.exe' },
      fileExists: (path) => path === 'D:\\Git\\bin\\bash.exe',
    });
    assert.equal(bash?.id, 'bash');
    assert.deepEqual(bash?.args('ls'), ['-lc', 'ls']);
    assert.equal(detectShellAdapter({ platform: 'linux', env: { SHELL: '/bin/bash' }, fileExists: () => true })?.id, 'bash');
    assert.equal(detectShellAdapter({ platform: 'linux', preferred: 'powershell', fileExists: () => true }), undefined);
  });

  test('cmd 8191 字节上限先拒绝并给出提示；配置上限可收紧', () => {
    const cmd = detectShellAdapter({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      fileExists: (path) => path.endsWith('cmd.exe'),
    });
    assert.ok(cmd);
    const long = checkCommandBudget('x'.repeat(9000), cmd);
    assert.equal(long.ok, false);
    assert.equal(long.code, 'COMMAND_TOO_LONG');
    assert.ok((long.message ?? '').includes('9000'));
    const tightened = checkCommandBudget('x'.repeat(400), cmd, 256);
    assert.equal(tightened.limit, 256);
    assert.equal(tightened.ok, false);
    const allowed = checkCommandBudget('x'.repeat(200), cmd, 256);
    assert.equal(allowed.limit, 256);
    assert.equal(allowed.ok, true);
    const rejected = checkCommandBudget('x'.repeat(500), cmd, 300);
    assert.equal(rejected.ok, false);
  });

  test('输出预算保留头尾并标注省略字符数', () => {
    const ok = clampOutputBudget('short', 100);
    assert.deepEqual(ok, { text: 'short', truncated: false, omittedChars: 0 });
    const clipped = clampOutputBudget(`HEAD${'x'.repeat(1000)}TAIL`, 100);
    assert.equal(clipped.truncated, true);
    assert.ok(clipped.omittedChars > 800);
    assert.ok(clipped.text.startsWith('HEAD'));
    assert.ok(clipped.text.endsWith('TAIL'));
    assert.match(clipped.text, /输出预算截断/);
  });
});
