import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { clearSessionGrants } from '../../sandbox/grants';
import { getSandboxRuntimeSnapshot, terminateAllSandboxes } from '../../sandbox/runtime-registry';
import { OsSandboxedExecutor } from '../../sandbox/sandboxed-executor';

const executor = new OsSandboxedExecutor();
const roots: string[] = [];
function mkroot(): string {
  const d = mkdtempSync(join(tmpdir(), 'mh-res-'));
  roots.push(d);
  return d;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function pidAlive(pid: number): boolean {
  try {
    execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).includes(`"${pid}"`);
    return execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
      .split('\n')
      .some((l) => l.includes(`,"${pid}",`));
  } catch {
    return false;
  }
}
async function waitUntil(fn: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

after(() => {
  terminateAllSandboxes();
  clearSessionGrants();
  for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 3 });
});

describe('Wave 6.1 OS 沙箱韧性测试（资源熔断 / 进程树回收 / 恢复 / 冷启动）', { skip: process.platform !== 'win32' }, () => {
  it('1. fork bomb 进程数上限熔断：ActiveProcessLimit 限制并发孙进程且宿主存活', async () => {
    const work = mkroot();
    const script = [
      `const { spawn } = require('node:child_process');`,
      `const kids = [];`,
      `for (let i = 0; i < 30; i++) { try { const c = spawn('cmd.exe', ['/c', 'ping -n 5 127.0.0.1 >nul'], { stdio: 'ignore' }); const rec = { c, dead: false }; c.on('error', () => { rec.dead = true; }); c.on('exit', () => { rec.dead = true; }); kids.push(rec); } catch {} }`,
      `let maxAlive = 0; const iv = setInterval(() => { const n = kids.filter(k => !k.dead && k.c.exitCode === null).length; if (n > maxAlive) maxAlive = n; }, 20);`,
      `setTimeout(() => { clearInterval(iv); for (const k of kids) { try { k.c.kill(); } catch {} } console.log(JSON.stringify({ maxAlive })); }, 1500);`,
    ].join('\n');
    const r = await executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', script],
      cwd: work,
      sandboxLevel: 'L1',
      timeoutMs: 20_000,
      limits: { maxActiveProcesses: 6, maxJobMemoryBytes: 2 * 1024 * 1024 * 1024 },
    });
    assert.equal(r.code, 0, r.stderr);
    const parsed = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}');
    assert.ok(
      typeof parsed.maxAlive === 'number' && parsed.maxAlive >= 1 && parsed.maxAlive <= 6,
      `Job 内同时存活孙进程峰值不得超过上限 6（含宿主 Node 占 1 槽），实际: ${r.stdout}`,
    );
    assert.equal(process.ppid > 0, true);
  });

  it('2. 内存炸弹触发 Job 内存上限终止而宿主与测试进程健康存活', async () => {
    const work = mkroot();
    const script = `const a=[]; for(let i=0;i<64;i++){ a.push(Buffer.alloc(128*1024*1024, 1)); } console.log('should-not-reach')`;
    const r = await executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['--max-old-space-size=2048', '-e', script],
      cwd: work,
      sandboxLevel: 'L1',
      timeoutMs: 25_000,
      limits: { maxJobMemoryBytes: 512 * 1024 * 1024 },
    });
    assert.notEqual(r.code, 0, 'Job 内存硬限额必须阻止超配内存');
    assert.equal(r.stdout.includes('should-not-reach'), false);
    assert.ok(process.memoryUsage().rss < 2 * 1024 * 1024 * 1024);
  });

  it('3. 强杀 helper 进程触发 KILL_ON_JOB_CLOSE 回收全部孙进程（PID 探活孤儿=0）', async () => {
    const work = mkroot();
    const pidFile = join(work, 'grand.pid');
    const script = `const fs=require('node:fs');const{spawn}=require('node:child_process');const c=spawn('powershell.exe',['-NoProfile','-Command','Start-Sleep 60'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},60000);`;
    const execPromise = executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', script],
      cwd: work,
      sandboxLevel: 'L1',
      timeoutMs: 30_000,
    });
    assert.equal(await waitUntil(() => existsSync(pidFile), 10_000), true);
    await sleep(300);
    const grandPid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.equal(pidAlive(grandPid), true);
    const snap = getSandboxRuntimeSnapshot();
    const helperPid = snap.active.find((a) => a.command === process.execPath)?.pid;
    assert.ok(helperPid, '应找到活跃 helper PID');
    execFileSync('taskkill', ['/PID', String(helperPid), '/F'], { windowsHide: true });
    await execPromise;
    assert.equal(await waitUntil(() => !pidAlive(grandPid), 5_000), true, `强杀 helper 后孙进程 ${grandPid} 应被 Job 回收`);
  });

  it('4. 宿主进程异常崩溃退出：父死 watchdog 回收整棵沙箱进程树（孤儿=0）', async () => {
    const work = mkroot();
    const helperBin = (await import('../../sandbox/sandboxed-executor')).verifyHelperBinary().path!;
    const statusFile = join(work, 'st.json');
    const pidFile = join(work, 'host-child.pid');
    const spec = {
      Command: 'powershell.exe',
      Args: [
        '-NoProfile',
        '-Command',
        `Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 60' -PassThru | Select-Object -ExpandProperty Id | Set-Content -LiteralPath '${pidFile.replace(/'/g, "''")}'; Start-Sleep 60`,
      ],
      Cwd: work,
      LowIntegrity: false,
      ParentPid: 0,
      StatusFile: statusFile,
      MaxJobMemoryBytes: 2 * 1024 * 1024 * 1024,
      MaxActiveProcesses: 64,
    };
    // 派生“假宿主” node 进程，由它设置自身 PID 给 helper 的 ParentPid，随后强杀假宿主（不带 /T 模拟崩溃）
    const fakeHostCode = `const { spawn } = require('node:child_process'); const s = JSON.parse(Buffer.from(process.env.SP,'base64').toString()); s.ParentPid = process.pid; const h = spawn(process.env.HB, [], { env: { ...process.env, MH_SANDBOX_SPEC_B64: Buffer.from(JSON.stringify(s)).toString('base64') }, stdio: 'ignore' }); h.on('exit', (c) => console.log('helper-exit', c)); console.log('HELPER_PID=' + h.pid); setTimeout(()=>{}, 60000);`;
    const fakeHost = spawn(process.execPath, ['-e', fakeHostCode], {
      env: { ...process.env, SP: Buffer.from(JSON.stringify(spec)).toString('base64'), HB: helperBin },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    fakeHost.stdout?.on('data', (d) => (out += d.toString()));
    let errOut = '';
    fakeHost.stderr?.on('data', (d) => (errOut += d.toString()));
    assert.equal(await waitUntil(() => out.includes('HELPER_PID=') && existsSync(pidFile), 10_000), true, '假宿主沙箱应先启动成功');
    await sleep(500);
    const grandMatch = /^\d+/m.exec(readFileSync(pidFile, 'utf8'));
    const grandPid = Number(grandMatch?.[0]);
    assert.equal(pidAlive(grandPid), true);
    execFileSync('taskkill', ['/PID', String(fakeHost.pid), '/F'], { windowsHide: true });
    await new Promise((r) => fakeHost.once('exit', r));
    assert.equal(await waitUntil(() => !pidAlive(grandPid), 8_000), true, `假宿主强杀后孙进程 ${grandPid} 必须被 watchdog+Job 回收`);
  });

  it('5. 一键 terminateAllSandboxes 终止所有活跃沙箱并清空活跃计数', async () => {
    const work = mkroot();
    const p1 = executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', 'setTimeout(()=>{},30000)'],
      cwd: work,
      sandboxLevel: 'L1',
      timeoutMs: 35_000,
    });
    const p2 = executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', 'setTimeout(()=>{},30000)'],
      cwd: work,
      sandboxLevel: 'L1',
      timeoutMs: 35_000,
    });
    assert.equal(await waitUntil(() => getSandboxRuntimeSnapshot().activeCount >= 2, 8_000), true);
    const before = getSandboxRuntimeSnapshot();
    assert.ok(before.activeCount >= 2);
    const res = terminateAllSandboxes();
    assert.ok(res.terminated >= 2);
    await Promise.all([p1, p2]);
    assert.equal(await waitUntil(() => getSandboxRuntimeSnapshot().activeCount === 0, 5_000), true);
  });

  it('6. L2 退出后工作目录 ACL 与 MIC 标签精确恢复原状（icacls 前后一致）', async () => {
    const work = mkroot();
    writeFileSync(join(work, 'pre.txt'), 'keep');
    const icacls = () => execFileSync('icacls', [work], { encoding: 'utf8' }).trim();
    const before = icacls();
    const r = await executor.execute({
      kind: 'shell',
      command: `Set-Content -LiteralPath '${join(work, 'inside.txt')}' -Value done`,
      cwd: work,
      sandboxLevel: 'L2',
      timeoutMs: 30_000,
    });
    assert.equal(r.code, 0, r.stderr);
    const afterIc = icacls();
    assert.equal(afterIc, before, `退出后 ACL/标签应无残留差异:\n前=${before}\n后=${afterIc}`);
  });

  it('7. 冷启动开销采样：helper 附加时延可稳定复测并输出实测中位数', async (t) => {
    const work = mkroot();
    const measure = async (level: 'L0' | 'L1') => {
      const t0 = performance.now();
      await executor.execute({
        kind: 'process',
        command: process.execPath,
        argv: ['-e', '0'],
        cwd: work,
        sandboxLevel: level,
        timeoutMs: 10_000,
      });
      return performance.now() - t0;
    };
    await measure('L0');
    await measure('L1');
    const l0: number[] = [];
    const l1: number[] = [];
    for (let i = 0; i < 12; i++) {
      l0.push(await measure('L0'));
      l1.push(await measure('L1'));
    }
    l0.sort((a, b) => a - b);
    l1.sort((a, b) => a - b);
    const med0 = l0[6]!;
    const med1 = l1[6]!;
    t.diagnostic(`L0 中位=${med0.toFixed(2)}ms, L1 中位=${med1.toFixed(2)}ms, 附加中位=${(med1 - med0).toFixed(2)}ms`);
    assert.ok(med1 - med0 < 250, `冷启动附加中位数不应出现数量级退化: ${(med1 - med0).toFixed(2)}ms`);
  });

  it('8. L2 执行器流式接口支持 async iteration 且返回 Promise 结果', async () => {
    const work = mkroot();
    const exec = executor.execute({ kind: 'shell', command: 'Write-Output stream-ok', cwd: work, sandboxLevel: 'L2', timeoutMs: 20_000 });
    let chunks = '';
    for await (const chunk of exec) chunks += chunk.text;
    const r = await exec;
    assert.equal(r.code, 0);
    assert.ok(chunks.includes('stream-ok'));
  });
});
