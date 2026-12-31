import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPathDenial } from './errors';
import { sanitizeEnvForSandbox } from './env-policy';
import { applySessionGrants } from './grants';
import { startLoopbackProxy, type LoopbackProxyHandle } from './loopback-proxy';
import { recordSandboxBlock, registerSandbox, unregisterSandbox } from './runtime-registry';
import type { ExecResult, OutputChunk, SandboxExecution, SandboxedExecutor, SandboxLevel, SandboxShellKind, SandboxSpec } from './types';

const WEB_AGENT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_HELPER_BIN = join(WEB_AGENT_ROOT, 'native', 'sandbox-helper', 'bin', 'sandbox-helper.exe');

export function helperPaths(): { bin: string; shaFile: string } {
  const override = process.env.MAHARNESS_SANDBOX_HELPER_BIN;
  if (override) return { bin: override, shaFile: `${override}.sha256` };
  return { bin: DEFAULT_HELPER_BIN, shaFile: join(WEB_AGENT_ROOT, 'native', 'sandbox-helper', 'bin', 'SHA256SUMS') };
}

export function verifyHelperBinary(binPath?: string): { ok: boolean; path: string; sha256?: string; expectedSha256?: string; error?: string } {
  const def = helperPaths();
  const bin = binPath ?? def.bin;
  const shaFile = binPath ? `${binPath}.sha256` : def.shaFile;
  if (!existsSync(bin)) return { ok: false, path: bin, error: 'sandbox-helper.exe 不存在' };
  const sha256 = createHash('sha256').update(readFileSync(bin)).digest('hex');
  if (!existsSync(shaFile)) return { ok: false, path: bin, sha256, error: 'SHA256SUMS 清单缺失（fail-closed）' };
  const expectedSha256 = readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0]?.toLowerCase();
  if (!expectedSha256 || expectedSha256 !== sha256) {
    return { ok: false, path: bin, sha256, expectedSha256, error: 'sandbox-helper SHA-256 与发布清单不一致（fail-closed 拒绝运行）' };
  }
  return { ok: true, path: bin, sha256, expectedSha256 };
}

let cachedPwshPath: string | null | undefined;
export function findPwsh7(): string | null {
  if (cachedPwshPath !== undefined) return cachedPwshPath;
  const candidates = [
    process.env.MAHARNESS_PWSH_BIN,
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'pwsh.exe'),
  ].filter((p): p is string => Boolean(p));
  for (const c of candidates) if (existsSync(c)) return (cachedPwshPath = c);
  const srRoot = join(process.env.LOCALAPPDATA ?? '', 'DoubaoWork', 'User Data', 'sandbox_runtime', 'bases');
  try {
    for (const dir of readdirSync(srRoot)) {
      const p = join(srRoot, dir, 'pwsh', 'pwsh.exe');
      if (existsSync(p)) return (cachedPwshPath = p);
    }
  } catch {
    /* 无此目录 */
  }
  cachedPwshPath = 'pwsh.exe';
  return cachedPwshPath;
}

export function resolveShellCommand(command: string, shellKind: SandboxShellKind = 'powershell', level: SandboxLevel = 'L1'): { file: string; args: string[] } {
  if (shellKind === 'cmd') return { file: process.env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', command] };
  if (shellKind === 'bash') return { file: 'bash.exe', args: ['-c', command] };
  if (level === 'L2') {
    const pwsh = findPwsh7();
    if (!pwsh) throw new Error('L2 沙箱需要 pwsh 7（Windows PowerShell 5.1 在 Low IL 下卡死）；请改用 L1');
    return { file: pwsh, args: ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; ${command}`] };
  }
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`] };
}

export interface ExecutorOptions {
  helperBin?: string;
}

export class OsSandboxedExecutor implements SandboxedExecutor {
  constructor(private readonly opts: ExecutorOptions = {}) {}

  execute(rawSpec: SandboxSpec): SandboxExecution {
    const spec = applySessionGrants(rawSpec, rawSpec.sessionKey);
    const level: SandboxLevel = spec.sandboxLevel ?? 'L1';
    const queue: OutputChunk[] = [];
    let wake: (() => void) | undefined;
    let streamDone = false;
    let cancelFn: (reason?: string) => void = () => {};
    const notify = () => {
      const pending = wake;
      wake = undefined;
      pending?.();
    };

    const result = new Promise<ExecResult>((resolvePromise, rejectPromise) => {
      this.runInternal(
        spec,
        level,
        queue,
        () => {
          streamDone = true;
          notify();
        },
        (fn) => {
          cancelFn = fn;
        },
        notify,
      ).then(resolvePromise, rejectPromise);
    });

    async function* iterate(): AsyncGenerator<OutputChunk> {
      let cursor = 0;
      while (true) {
        if (cursor < queue.length) {
          yield queue[cursor++]!;
          continue;
        }
        if (streamDone) return;
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }
    return Object.assign(result, { [Symbol.asyncIterator]: iterate, cancel: (reason?: string) => cancelFn(reason) }) as SandboxExecution;
  }

  private async runInternal(
    spec: SandboxSpec,
    level: SandboxLevel,
    queue: OutputChunk[],
    onStreamEnd: () => void,
    setCancel: (fn: (reason?: string) => void) => void,
    notify: () => void,
  ): Promise<ExecResult> {
    let proxy: LoopbackProxyHandle | undefined;
    try {
      if (spec.network?.requireHardNetworkIsolation) {
        throw new Error('NETWORK_HARD_ISOLATION_UNAVAILABLE: 当前非管理员环境仅提供回环白名单代理（proxy-env）约束；按 fail-closed 拒绝执行');
      }
      const envOverrides: Record<string, string> = {};
      if (spec.network?.mode === 'proxy' || spec.network?.mode === 'deny') {
        proxy = await startLoopbackProxy({ mode: spec.network.mode, allowedHosts: spec.network.allowedHosts, allowedLocalPorts: spec.network.allowedLocalPorts });
        for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) envOverrides[k] = `http://127.0.0.1:${proxy.port}`;
        envOverrides.NO_PROXY = '';
        envOverrides.no_proxy = '';
        envOverrides.NODE_USE_ENV_PROXY = '1';
      }
      const cwd = spec.cwd || process.cwd();
      mkdirSync(cwd, { recursive: true });
      const env = sanitizeEnvForSandbox({
        base: spec.env ?? (process.env as Record<string, string | undefined>),
        overrides: envOverrides,
        mode: spec.envMode ?? 'scrub-secrets',
        allowlist: spec.envAllowlist,
        allowSecretEnv: spec.allowSecretEnv,
      });
      const execTarget =
        spec.kind === 'shell'
          ? resolveShellCommand(spec.command, spec.shellKind ?? 'powershell', level)
          : { file: spec.command, args: spec.argv ?? [] };
      return await this.spawnAndCollect({ spec, level, cwd, target: execTarget, env, proxyActive: Boolean(proxy), queue, setCancel, notify });
    } finally {
      onStreamEnd();
      if (proxy) await proxy.close().catch(() => {});
    }
  }

  private buildChild(spec: SandboxSpec, level: SandboxLevel, cwd: string, target: { file: string; args: string[] }, env: Record<string, string>, limits: SandboxSpec['limits']): { child: ChildProcess; statusFile: string; lowTempDir?: string } {
    const statusFile = join(tmpdir(), `mh-sb-status-${randomUUID()}.json`);
    if (level === 'L0') {
      return { child: spawn(target.file, target.args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }), statusFile };
    }
    if (process.platform !== 'win32') throw new Error('L1/L2 OS 沙箱当前仅在 Windows 原生支持；非 Windows 请显式使用 L0');
    const verify = verifyHelperBinary(this.opts.helperBin);
    if (!verify.ok) throw new Error(`SANDBOX_HELPER_UNAVAILABLE: ${verify.error}`);
    const writable = [...new Set([cwd, ...(spec.writableDirs ?? [])])];
    let lowTempDir: string | undefined;
    if (level === 'L2') {
      lowTempDir = mkdtempSync(join(tmpdir(), 'mh-lowtmp-'));
      writable.push(lowTempDir);
      env.TEMP = lowTempDir;
      env.TMP = lowTempDir;
    }
    const helperSpec = {
      Command: target.file,
      Args: target.args,
      Cwd: cwd,
      Env: env,
      AllowSecretEnv: Boolean(spec.allowSecretEnv),
      AllowEnvKeys: spec.envAllowlist ?? [],
      MaxJobMemoryBytes: limits?.maxJobMemoryBytes ?? 2 * 1024 * 1024 * 1024,
      MaxProcessMemoryBytes: limits?.maxProcessMemoryBytes ?? 0,
      MaxActiveProcesses: limits?.maxActiveProcesses ?? 64,
      MaxCpuTimeMs: limits?.maxCpuTimeMs ?? 0,
      CpuRatePercent: limits?.cpuRatePercent ?? 0,
      LowIntegrity: level === 'L2',
      WritableDirs: writable,
      ParentPid: process.pid,
      StatusFile: statusFile,
    };
    const child = spawn(verify.path, [], {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, MH_SANDBOX_SPEC_B64: Buffer.from(JSON.stringify(helperSpec)).toString('base64') },
    });
    child.stdin?.end();
    return { child, statusFile, lowTempDir };
  }

  private async spawnAndCollect(input: {
    spec: SandboxSpec;
    level: SandboxLevel;
    cwd: string;
    target: { file: string; args: string[] };
    env: Record<string, string>;
    proxyActive: boolean;
    queue: OutputChunk[];
    setCancel: (fn: (reason?: string) => void) => void;
    notify: () => void;
  }): Promise<ExecResult> {
    const { spec, level } = input;
    const timeoutMs = spec.timeoutMs ?? 120_000;
    const maxOutput = spec.maxOutputBytes ?? 128_000;
    const startedAt = Date.now();
    const { child, statusFile, lowTempDir } = this.buildChild(spec, level, input.cwd, input.target, input.env, spec.limits);
    const id = randomUUID();

    return new Promise<ExecResult>((resolvePromise) => {
      let stdout = '';
      let stderr = '';
      let truncated = false;
      let timedOut = false;
      let cancelled = false;
      let settled = false;
      const killAll = () => {
        try {
          if (child.pid && process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          child.kill('SIGKILL');
        } catch {
          /* 已退出 */
        }
      };
      input.setCancel(() => {
        if (!settled) {
          cancelled = true;
          killAll();
        }
      });
      registerSandbox({ id, pid: child.pid, level, command: spec.command, startedAt, kill: killAll });
      const timer = setTimeout(() => {
        timedOut = true;
        killAll();
      }, timeoutMs);
      timer.unref?.();
      const onAbort = () => {
        if (!settled) {
          cancelled = true;
          killAll();
        }
      };
      spec.signal?.addEventListener('abort', onAbort, { once: true });
      const finishCleanup = () => {
        unregisterSandbox(id);
        clearTimeout(timer);
        spec.signal?.removeEventListener('abort', onAbort);
        if (lowTempDir) rmSync(lowTempDir, { recursive: true, force: true, maxRetries: 3 });
      };
      child.stdout?.on('data', (d: Buffer) => {
        const text = d.toString('utf8');
        truncated ||= stdout.length + text.length > maxOutput;
        stdout += text.slice(0, Math.max(0, maxOutput - stdout.length));
        input.queue.push({ stream: 'stdout', text });
        input.notify();
      });
      child.stderr?.on('data', (d: Buffer) => {
        const text = d.toString('utf8');
        truncated ||= stderr.length + text.length > maxOutput;
        stderr += text.slice(0, Math.max(0, maxOutput - stderr.length));
        input.queue.push({ stream: 'stderr', text });
        input.notify();
      });
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        finishCleanup();
        resolvePromise({ code: -1, stdout, stderr: `${stderr}\n${err.message}`.trim(), sandboxLevel: level, durationMs: Date.now() - startedAt });
      });
      child.once('close', (code) => {
        if (settled) return;
        settled = true;
        finishCleanup();
        const extra = readStatusExtra(statusFile, lowTempDir);
        const denied = !timedOut && !cancelled && (code ?? 0) !== 0 && level === 'L2' ? (classifyPathDenial(`${stderr}\n${stdout}`) ?? undefined) : undefined;
        if (denied) recordSandboxBlock('path');
        resolvePromise({
          code: code ?? -1,
          stdout,
          stderr,
          truncated,
          timedOut,
          cancelled,
          sandboxLevel: level,
          durationMs: Date.now() - startedAt,
          ...extra,
          denied,
          networkEnforcement: input.proxyActive ? 'proxy-env' : 'none',
        });
      });
    });
  }
}

function readStatusExtra(statusFile: string, _lowTempDir?: string): Partial<ExecResult> {
  try {
    if (existsSync(statusFile)) {
      const st = JSON.parse(readFileSync(statusFile, 'utf8')) as Record<string, unknown>;
      rmSync(statusFile, { force: true });
      return {
        peakJobMemoryBytes: typeof st.peakJobMemoryBytes === 'number' ? st.peakJobMemoryBytes : undefined,
        lowIntegrityApplied: typeof st.lowIntegrityApplied === 'boolean' ? st.lowIntegrityApplied : undefined,
        jobAssigned: st.jobAssigned === true ? true : undefined,
        setupElapsedUs: typeof st.setupElapsedUs === 'number' ? st.setupElapsedUs : undefined,
      };
    }
  } catch {
    /* 忽略状态文件解析异常 */
  }
  return {};
}
