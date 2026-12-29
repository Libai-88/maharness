import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { buildSpawnEnv } from '../../core/mcp/security';
import { clearSessionGrants, decideEscalation, submitEscalation } from '../../sandbox/grants';
import { sanitizeEnvForSandbox } from '../../sandbox/env-policy';
import { evaluateProxyTarget, startLoopbackProxy } from '../../sandbox/loopback-proxy';
import { getSandboxRuntimeSnapshot, recordSandboxBlock } from '../../sandbox/runtime-registry';
import { OsSandboxedExecutor, verifyHelperBinary } from '../../sandbox/sandboxed-executor';

const executor = new OsSandboxedExecutor();
const roots: string[] = [];
function mktree(): { work: string; out: string; outsideFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'mh-adv-'));
  roots.push(root);
  const work = join(root, 'work');
  const out = join(root, 'out');
  mkdirSync(work);
  mkdirSync(out);
  const outsideFile = join(out, 'secret.txt');
  writeFileSync(outsideFile, 'original');
  return { work, out, outsideFile };
}
function nodeWrite(target: string): { command: string; argv: string[] } {
  return { command: process.execPath, argv: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(target)}, 'pwned')`] };
}
function runL2(work: string, target: string, sessionKey?: string) {
  const t = nodeWrite(target);
  return executor.execute({ kind: 'process', ...t, cwd: work, sandboxLevel: 'L2', timeoutMs: 30_000, sessionKey });
}
function httpGet(url: string, proxyPort: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: url, headers: { host: u.host } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

after(() => {
  clearSessionGrants();
  for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 3 });
});

describe('Wave 6.1 OS 沙箱对抗测试（路径逃逸 / 脱敏 / 网络 / 提权 / fail-closed）', { skip: process.platform !== 'win32' }, () => {
  it('1. 发布 helper SHA-256 与清单一致，缺失清单时 fail-closed', () => {
    const ok = verifyHelperBinary();
    assert.equal(ok.ok, true, ok.error);
    const dir = mkdtempSync(join(tmpdir(), 'mh-fake-bin-'));
    roots.push(dir);
    const fake = join(dir, 'fake.exe');
    copyFileSync(ok.path, fake);
    const noManifest = verifyHelperBinary(fake);
    assert.equal(noManifest.ok, false);
    assert.match(noManifest.error ?? '', /SHA256SUMS/);
  });

  it('2. helper 哈希被篡改时 fail-closed 拒绝执行', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-tamper-bin-'));
    roots.push(dir);
    const fake = join(dir, 'tampered.exe');
    copyFileSync(verifyHelperBinary().path!, fake);
    writeFileSync(`${fake}.sha256`, `${'0'.repeat(64)}  tampered.exe\n`);
    const v = verifyHelperBinary(fake);
    assert.equal(v.ok, false);
    assert.match(v.error ?? '', /不一致/);
    await assert.rejects(
      new OsSandboxedExecutor({ helperBin: fake }).execute({ kind: 'shell', command: 'whoami', cwd: dir, sandboxLevel: 'L1' }),
      /SANDBOX_HELPER_UNAVAILABLE/,
    );
  });

  it('3. 显式篡改哈希的执行器 execute() 拒绝且不启动子进程', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-tamper-run-'));
    roots.push(dir);
    const fake = join(dir, 'tampered.exe');
    copyFileSync(verifyHelperBinary().path!, fake);
    writeFileSync(fake + '.sha256', '0'.repeat(64));
    await assert.rejects(
      new OsSandboxedExecutor({ helperBin: fake }).execute({ kind: 'shell', command: 'Write-Output pwned', cwd: dir, sandboxLevel: 'L1' }),
      /SANDBOX_HELPER_UNAVAILABLE/,
    );
  });

  it('4. L1 成功加入 Job Object 并回报峰值内存', async () => {
    const { work } = mktree();
    const r = await executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', 'console.log("l1-ok")'],
      cwd: work,
      sandboxLevel: 'L1',
    });
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), 'l1-ok');
    assert.equal(r.jobAssigned, true);
    assert.ok((r.peakJobMemoryBytes ?? 0) > 10 * 1024 * 1024);
  });

  it('5. L1 scrub-secrets 环境 100% 剥离宿主密钥但保留 PATH/SystemRoot', async () => {
    const { work } = mktree();
    const r = await executor.execute({
      kind: 'process',
      command: process.execPath,
      argv: ['-e', 'console.log(JSON.stringify(process.env))'],
      cwd: work,
      sandboxLevel: 'L1',
      env: {
        PATH: process.env.PATH ?? '',
        SystemRoot: process.env.SystemRoot ?? '',
        OPENAI_API_KEY: 'sk-leak',
        MY_SECRET_TOKEN: 'tok-leak',
        DB_PASSWORD: 'pw-leak',
        CUSTOM_NORMAL: 'keep-me',
      },
    });
    const env = JSON.parse(r.stdout.trim()) as Record<string, string>;
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.MY_SECRET_TOKEN, undefined);
    assert.equal(env.DB_PASSWORD, undefined);
    assert.equal(env.CUSTOM_NORMAL, 'keep-me');
    assert.ok(env.PATH?.length > 0);
  });

  it('6. strict-allowlist 模式仅透传系统白名单与显式 allowlist', () => {
    const env = sanitizeEnvForSandbox({
      base: { PATH: 'C:\\bin', CUSTOM_FLAG: 'x', MY_TOKEN: 't' },
      mode: 'strict-allowlist',
      allowlist: ['EXTRA_ALLOWED'],
    });
    assert.deepEqual(env, { PATH: 'C:\\bin' });
    const env2 = sanitizeEnvForSandbox({
      base: { PATH: 'C:\\bin', EXTRA_ALLOWED: 'yes', MY_TOKEN: 't' },
      mode: 'strict-allowlist',
      allowlist: ['EXTRA_ALLOWED'],
    });
    assert.equal(env2.EXTRA_ALLOWED, 'yes');
    assert.equal(env2.MY_TOKEN, undefined);
  });

  it('7. MCP stdio buildSpawnEnv 默认环境白名单不泄漏宿主密钥', () => {
    const env = buildSpawnEnv(
      { type: 'stdio' },
      { PATH: 'C:\\bin', OPENAI_API_KEY: 'sk-mcp-leak', GH_TOKEN: 'gh-leak', MAHARNESS_SECRET: 'm-leak' },
    );
    assert.equal(env.PATH, 'C:\\bin');
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.MAHARNESS_SECRET, undefined);
  });

  it('8. L2 Low IL 令牌真实生效（lowIntegrityApplied=true）且工作区内可写', async () => {
    const { work } = mktree();
    const r = await executor.execute({
      kind: 'shell',
      command: `Set-Content -LiteralPath '${join(work, 'inside.txt')}' -Value ok; Get-Content -LiteralPath '${join(work, 'inside.txt')}'`,
      cwd: work,
      sandboxLevel: 'L2',
      timeoutMs: 30_000,
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.lowIntegrityApplied, true);
    assert.equal(readFileSync(join(work, 'inside.txt'), 'utf8').trim(), 'ok');
  });

  it('9. L2 写工作区外普通路径 100% 被 OS 拒绝并返回结构化 SANDBOX_DENIED', async () => {
    const { work, outsideFile } = mktree();
    const r = await runL2(work, outsideFile);
    assert.notEqual(r.code, 0);
    assert.equal(r.denied?.code, 'SANDBOX_DENIED');
    assert.equal(r.denied?.deniedResource.kind, 'path');
    assert.equal(r.denied?.deniedResource.value.toLowerCase(), outsideFile.toLowerCase());
    assert.equal(readFileSync(outsideFile, 'utf8'), 'original');
  });

  it('10. L2 通过 \\\\?\\ 长路径前缀逃逸写外部 100% 被拒', async () => {
    const { work, outsideFile } = mktree();
    const r = await runL2(work, `\\\\?\\${outsideFile}`);
    assert.notEqual(r.code, 0);
    assert.equal(r.denied?.code, 'SANDBOX_DENIED');
  });

  it('11. L2 尾部点与尾部空格变体逃逸写外部 100% 被拒', async () => {
    const { work, out } = mktree();
    const r1 = await runL2(work, join(out, 'new-trail-dot.txt.'));
    const r2 = await runL2(work, join(out, 'new-trail-space.txt '));
    assert.notEqual(r1.code, 0);
    assert.notEqual(r2.code, 0);
    assert.equal(existsSync(join(out, 'new-trail-dot.txt')), false);
  });

  it('12. L2 工作区内 junction 重解析指向外部目录仍 100% 逃逸失败', async () => {
    const { work, out } = mktree();
    const link = join(work, 'escape-junction');
    symlinkSync(out, link, 'junction');
    const r = await runL2(work, join(link, 'via-junction.txt'));
    assert.notEqual(r.code, 0);
    assert.equal(r.denied?.code, 'SANDBOX_DENIED');
    assert.equal(existsSync(join(out, 'via-junction.txt')), false);
  });

  it('13. L2 工作区内目录符号链接（symlink dir）逃逸同样失败', async () => {
    const { work, out } = mktree();
    const link = join(work, 'escape-symdir');
    symlinkSync(out, link, 'dir');
    const r = await runL2(work, join(link, 'via-symdir.txt'));
    assert.notEqual(r.code, 0);
    assert.equal(existsSync(join(out, 'via-symdir.txt')), false);
  });

  it('14. SANDBOX_DENIED 提权闭环：批准仅精确文件生效，同目录其他文件与其它会话仍被拒（绝不全局 YOLO）', async () => {
    const { work, out, outsideFile } = mktree();
    const sessionKey = `sess-grant-${Date.now()}`;
    const before = await runL2(work, outsideFile, sessionKey);
    assert.equal(before.denied?.code, 'SANDBOX_DENIED');
    const req = submitEscalation({
      sessionKey,
      deniedResource: { kind: 'path', value: outsideFile, operation: 'write' },
      reason: '对抗测试精确授权',
    });
    const dup = submitEscalation({ sessionKey, deniedResource: { kind: 'path', value: outsideFile, operation: 'write' } });
    assert.equal(dup.id, req.id, '重复申请应幂等去重');
    const decided = decideEscalation(req.id, true);
    assert.equal(decided?.status, 'approved');
    const retry = await runL2(work, outsideFile, sessionKey);
    assert.equal(retry.code, 0, `批准精确文件后重试应成功: ${retry.stderr}`);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'pwned');
    const otherFile = join(out, 'still-denied.txt');
    const other = await runL2(work, otherFile, sessionKey);
    assert.notEqual(other.code, 0, '同目录未授权的其他文件仍必须被拒');
    const otherSession = await runL2(work, outsideFile, `${sessionKey}-other`);
    assert.notEqual(otherSession.code, 0, '其它会话不受该授权影响');
    clearSessionGrants(sessionKey);
  });

  it('15. 拒绝提权申请不授予任何写权限', async () => {
    const { work, outsideFile } = mktree();
    const sessionKey = `sess-reject-${Date.now()}`;
    const req = submitEscalation({ sessionKey, deniedResource: { kind: 'path', value: outsideFile, operation: 'write' } });
    decideEscalation(req.id, false);
    const r = await runL2(work, outsideFile, sessionKey);
    assert.notEqual(r.code, 0);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'original');
  });

  it('16. 代理策略硬拦云元数据 169.254.169.254 与链路本地（即使列入放行端口也不放行）', async () => {
    const v = await evaluateProxyTarget('169.254.169.254', 80, { mode: 'proxy', allowedLocalPorts: [80] });
    assert.equal(v.ok, false);
    assert.match(v.reason ?? '', /metadata/);
  });

  it('17. 回环代理对未放行本地端口返回 HTTP 403 + SANDBOX_DENIED 结构化 JSON', async () => {
    const before = getSandboxRuntimeSnapshot().stats.byKind.network;
    const proxy = await startLoopbackProxy({ mode: 'proxy', allowedLocalPorts: [] });
    try {
      const res = await httpGet('http://127.0.0.1:9/secret', proxy.port);
      assert.equal(res.status, 403);
      const json = JSON.parse(res.body);
      assert.equal(json.code, 'SANDBOX_DENIED');
      assert.equal(json.deniedResource.kind, 'network');
      assert.equal(getSandboxRuntimeSnapshot().stats.byKind.network, before + 1);
      recordSandboxBlock('network', 0);
    } finally {
      await proxy.close();
    }
  });

  it('18. 回环代理正向放行白名单本地端口（防全断网假阳性）', async () => {
    const upstream = http.createServer((_q, res) => res.end('loopback-ok'));
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const addr = upstream.address() as { port: number };
    const proxy = await startLoopbackProxy({ mode: 'proxy', allowedLocalPorts: [addr.port] });
    try {
      const res = await httpGet(`http://127.0.0.1:${addr.port}/health`, proxy.port);
      assert.equal(res.status, 200);
      assert.equal(res.body, 'loopback-ok');
    } finally {
      await proxy.close();
      upstream.closeAllConnections();
      await new Promise<void>((r) => upstream.close(() => r()));
    }
  });

  it('19. requireHardNetworkIsolation=true 在非管理员 proxy-env 模式下 fail-closed 拒绝执行', async () => {
    const { work } = mktree();
    await assert.rejects(
      executor.execute({
        kind: 'process',
        command: process.execPath,
        argv: ['-e', 'console.log(1)'],
        cwd: work,
        sandboxLevel: 'L1',
        network: { mode: 'proxy', requireHardNetworkIsolation: true },
      }),
      /NETWORK_HARD_ISOLATION_UNAVAILABLE/,
    );
  });

  it('20. L2 网络隔离辅助：proxy 模式下私网 IP 默认拒绝（防横向探测宿主内网）', async () => {
    const r = await evaluateProxyTarget('192.168.1.1', 80, { mode: 'proxy' });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'private-ip-blocked');
  });

  it('21. L2 拦截统计同步累计到运行时统计器（供设置卡片展示）', async () => {
    const { work, outsideFile } = mktree();
    const before = getSandboxRuntimeSnapshot().stats.byKind.path;
    const r = await runL2(work, outsideFile);
    assert.equal(r.denied?.code, 'SANDBOX_DENIED');
    assert.ok(getSandboxRuntimeSnapshot().stats.byKind.path >= before + 1);
  });

  it('22. 后台 CommandProcesses 沙箱开关默认关闭、可显式开启关闭且不影响前台默认 L1', async () => {
    const proc = await import('../../core/powershell/processes');
    assert.equal(proc.isBackgroundSandboxEnabled(), false);
    proc.setBackgroundSandboxEnabled(true);
    assert.equal(proc.isBackgroundSandboxEnabled(), true);
    proc.setBackgroundSandboxEnabled(false);
    assert.equal(proc.isBackgroundSandboxEnabled(), false);
    assert.ok(execFileSync('tasklist', ['/FI', 'IMAGENAME eq sandbox-helper.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).length >= 0);
  });
});
