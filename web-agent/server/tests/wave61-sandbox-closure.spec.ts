import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { configureSandboxSettingsPersistence, getSandboxHostSettings, updateSandboxHostSettings } from '../../sandbox/host-service';
import { buildBackgroundSandboxSpawn, runSandboxedProcess } from '../../sandbox/process-runner';
import { setBackgroundSandboxEnabled, isBackgroundSandboxEnabled } from '../../core/powershell/processes';
import { runCommand } from '../../core/document/ocr-host';
import { runRipgrep } from '../../core/tools-fs/ripgrep';

const createdDirs: string[] = [];
function mktemp(): string {
  const d = mkdtempSync(join(tmpdir(), 'mh-w61-test-'));
  createdDirs.push(d);
  return d;
}

describe('Wave 6.1 尾项收口：外部命令与后台沙箱统一收口 + 设置持久化', () => {
  beforeEach(() => {
    configureSandboxSettingsPersistence(null);
  });

  afterEach(() => {
    configureSandboxSettingsPersistence(null);
    setBackgroundSandboxEnabled(null);
    delete process.env.MH_TEST_SECRET_TOKEN;
    for (const d of createdDirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* 子进程句柄释放延迟时忽略清理失败 */
      }
    }
  });

  it('宿主沙箱设置持久化落盘、重启加载一致、损坏 JSON 收敛为安全默认值', () => {
    const settingsFile = join(mktemp(), 'sandbox-settings.json');
    configureSandboxSettingsPersistence(settingsFile);
    const saved = updateSandboxHostSettings({
      defaultLevel: 'L2',
      backgroundSandboxEnabled: true,
      processSandboxEnabled: false,
      maxActiveProcesses: 32,
    });
    assert.equal(saved.backgroundSandboxEnabled, true);
    assert.equal(existsSync(settingsFile), true);
    assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).processSandboxEnabled, false);

    configureSandboxSettingsPersistence(null);
    assert.equal(getSandboxHostSettings().backgroundSandboxEnabled, false);
    configureSandboxSettingsPersistence(settingsFile);
    const restored = getSandboxHostSettings();
    assert.equal(restored.defaultLevel, 'L2');
    assert.equal(restored.backgroundSandboxEnabled, true);
    assert.equal(restored.processSandboxEnabled, false);
    assert.equal(restored.maxActiveProcesses, 32);

    updateSandboxHostSettings({ defaultLevel: 'L9' as never, maxJobMemoryBytes: 123 });
    assert.equal(getSandboxHostSettings().defaultLevel, 'L2');

    writeFileSync(settingsFile, '{broken json', 'utf8');
    const recovered = configureSandboxSettingsPersistence(settingsFile);
    assert.equal(recovered.defaultLevel, 'L1');
    assert.equal(recovered.envMode, 'scrub-secrets');
    assert.equal(recovered.processSandboxEnabled, true);
  });

  it('后台沙箱开关与宿主设置联动（显式覆盖优先），spawn env 脱敏密钥且 StatusFile 唯一隔离', () => {
    const settingsFile = join(mktemp(), 'sandbox-settings.json');
    configureSandboxSettingsPersistence(settingsFile);
    updateSandboxHostSettings({ backgroundSandboxEnabled: true, envMode: 'scrub-secrets' });
    assert.equal(isBackgroundSandboxEnabled(), true);
    setBackgroundSandboxEnabled(false);
    assert.equal(isBackgroundSandboxEnabled(), false);
    setBackgroundSandboxEnabled(null);
    assert.equal(isBackgroundSandboxEnabled(), true);

    process.env.MH_TEST_SECRET_TOKEN = 'super-secret-token-value';
    const s1 = buildBackgroundSandboxSpawn(['-NoProfile', '-Command', 'Write-Output hello'], mktemp());
    const s2 = buildBackgroundSandboxSpawn(['-NoProfile', '-Command', 'Write-Output hello'], mktemp());
    assert.equal(s1.env.MH_TEST_SECRET_TOKEN, undefined);
    assert.ok(Boolean(s1.env.Path || s1.env.PATH));
    assert.notEqual(s1.statusFile, s2.statusFile);
    assert.ok(s1.env.MH_SANDBOX_SPEC_B64);
    const specB64 = s1.env.MH_SANDBOX_SPEC_B64 ?? '';
    const decoded = JSON.parse(Buffer.from(specB64, 'base64').toString('utf8'));
    assert.equal(decoded.StatusFile, s1.statusFile);
  });

  it('runSandboxedProcess 在 L0 下支持实时行回调提前取消，在 L1 沙箱下完整交付多行输出', { timeout: 45_000 }, async () => {
    const cwd = mktemp();
    updateSandboxHostSettings({ processSandboxEnabled: false, defaultLevel: 'L1' });
    const linesL0: string[] = [];
    const t0 = Date.now();
    const resL0 = await runSandboxedProcess({
      command: process.execPath,
      argv: ['-e', "console.log('l1'); console.log('l2'); setTimeout(()=>{}, 30000);"],
      cwd,
      timeoutMs: 15_000,
      onStdoutLine: (line) => {
        linesL0.push(line);
        return line === 'l1';
      },
    });
    assert.ok(Date.now() - t0 < 5_000, `L0 提前取消应快速返回：${Date.now() - t0}ms`);
    assert.equal(resL0.earlyStopped, true);
    assert.deepEqual(linesL0, ['l1']);
    assert.equal(resL0.sandboxLevel, 'L0');

    updateSandboxHostSettings({ processSandboxEnabled: true, defaultLevel: 'L1' });
    const linesL1: string[] = [];
    const resL1 = await runSandboxedProcess({
      command: process.execPath,
      argv: ['-e', "console.log('a1'); console.log('a2');"],
      cwd,
      timeoutMs: 15_000,
      onStdoutLine: (line) => {
        linesL1.push(line);
      },
    });
    assert.equal(resL1.code, 0);
    // L1 原生 OS 沙箱按设计仅在 win32 启用（process-runner.ts useNative 判定），其他平台回退 L0 但同样完整交付输出
    assert.equal(resL1.sandboxLevel, process.platform === 'win32' ? 'L1' : 'L0');
    assert.deepEqual(linesL1, ['a1', 'a2']);
  });

  it('L1 沙箱长驻子进程首行 stdout 实时交付并支持提前停止（回归 startupInfo 字段顺序）', { timeout: 45_000 }, async () => {
    const cwd = mktemp();
    updateSandboxHostSettings({ processSandboxEnabled: true, defaultLevel: 'L1' });
    const lines: string[] = [];
    const arrivals: number[] = [];
    const t0 = Date.now();
    const res = await runSandboxedProcess({
      command: process.execPath,
      argv: ['-e', "console.log('live-1'); setTimeout(()=>{}, 30000);"],
      cwd,
      timeoutMs: 15_000,
      onStdoutLine: (line) => {
        arrivals.push(Date.now() - t0);
        lines.push(line);
        return line === 'live-1';
      },
    });
    assert.equal(res.sandboxLevel, process.platform === 'win32' ? 'L1' : 'L0');
    assert.deepEqual(lines, ['live-1']);
    assert.equal(res.earlyStopped, true);
    assert.ok((arrivals[0] ?? 99_999) < 5_000, `L1 首行 stdout 应实时到达：${arrivals[0]}ms`);
    assert.ok(Date.now() - t0 < 5_000, `L1 提前停止应快速返回：${Date.now() - t0}ms`);
  });

  it('runCommand（外部 OCR 命令）保留原超时/取消精确错误文案，并支持沙箱开关回退', { timeout: 45_000 }, async () => {
    const cwd = mktemp();
    updateSandboxHostSettings({ processSandboxEnabled: true, defaultLevel: 'L1' });
    const ok = await runCommand(process.execPath, ['-e', 'process.stdout.write("ocr-ok")'], cwd, 10_000);
    assert.equal(ok.code, 0);
    assert.equal(ok.stdout, 'ocr-ok');

    await assert.rejects(runCommand(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], cwd, 600), /外部命令超时（600ms）/);

    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 300);
    await assert.rejects(runCommand(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], cwd, 15_000, ctrl.signal), /OCR 已取消/);

    updateSandboxHostSettings({ processSandboxEnabled: false });
    const legacyOk = await runCommand(process.execPath, ['-e', 'process.stdout.write("legacy-ok")'], cwd, 10_000);
    assert.equal(legacyOk.stdout, 'legacy-ok');
  });

  it('runRipgrep 接入沙箱执行器并保持 limit 截断与取消语义', { timeout: 30_000 }, async (t) => {
    const dir = mktemp();
    updateSandboxHostSettings({ processSandboxEnabled: true, defaultLevel: 'L1' });
    writeFileSync(join(dir, 'sample-a.txt'), 'alpha_needle\nbeta_needle\ngamma_needle\n', 'utf8');

    const ctrl = new AbortController();
    ctrl.abort(new Error('caller-cancelled'));
    await assert.rejects(runRipgrep(dir, { pattern: 'needle', limit: 50 }, ctrl.signal), /caller-cancelled/);

    // 未安装 ripgrep 的环境（如 Linux CI runner）：runRipgrep 按契约优雅降级返回 null 而不抛错
    const rgAvailable = spawnSync('rg', ['--version'], { stdio: 'ignore' }).status === 0;
    if (!rgAvailable) {
      assert.equal(await runRipgrep(dir, { pattern: 'needle', limit: 1 }), null);
      t.diagnostic('当前环境未安装 rg，已验证缺失降级返回 null，跳过实机截断断言');
      return;
    }

    const out = await runRipgrep(dir, { pattern: 'needle', limit: 1 });
    assert.ok(out);
    assert.equal(out?.truncated, true);
    assert.ok((out?.matches.length ?? 0) <= 2);
  });
});
