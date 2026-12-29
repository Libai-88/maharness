import { spawn } from 'node:child_process';
import type { ShellExecResolver, ShellKindLike } from './shell-legacy';
import { getSandboxHostSettings } from './host-service';
import { OsSandboxedExecutor } from './sandboxed-executor';
import type { SandboxDeniedInfo, SandboxLevel } from './types';

export interface RunShellLikeInput {
  command: string;
  timeoutMs: number;
  cwd: string;
  signal?: AbortSignal;
  isolated?: boolean;
  legacyEnv?: () => NodeJS.ProcessEnv;
  shell?: ShellKindLike;
  level?: SandboxLevel;
  sessionKey?: string;
  resolveExec: ShellExecResolver;
  streamCap: number;
}

export interface RunShellLikeResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  denied?: SandboxDeniedInfo;
}

/** L0 兼容模式：与 core/powershell 原 runPowershell 完全一致的直接 spawn 与超时/取消语义。 */
export function runLegacyShell(input: RunShellLikeInput): Promise<RunShellLikeResult> {
  const { command, timeoutMs, cwd, signal, isolated, shell, resolveExec, streamCap } = input;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('命令已取消'));
      return;
    }
    const exec = resolveExec(command, shell ?? 'auto');
    if (!exec) {
      reject(new Error(`未找到可用的 ${shell} 本机 shell`));
      return;
    }
    const ps = spawn(exec.command, exec.args, {
      windowsHide: true,
      ...(isolated ? { env: input.legacyEnv?.() } : {}),
      cwd,
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    let terminalError: Error | undefined;
    const timer = setTimeout(() => {
      terminalError = new Error(`命令执行超时（${timeoutMs / 1000}s），已终止`);
      killLegacyTree(ps);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled || terminalError) return;
      terminalError = signal?.reason instanceof Error ? signal.reason : new Error('命令已取消');
      killLegacyTree(ps);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    ps.stdout.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      truncated ||= text.length > streamCap - stdout.length;
      stdout += text.slice(0, Math.max(0, streamCap - stdout.length));
    });
    ps.stderr.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      truncated ||= text.length > streamCap - stderr.length;
      stderr += text.slice(0, Math.max(0, streamCap - stderr.length));
    });
    ps.on('error', (err) => {
      terminalError ??= err;
    });
    ps.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (terminalError) reject(terminalError);
      else resolve({ code: code ?? -1, stdout, stderr, truncated });
    });
    if (signal?.aborted) onAbort();
  });
}

function killLegacyTree(ps: ReturnType<typeof spawn>): void {
  if (process.platform === 'win32' && ps.pid) {
    try {
      spawn('taskkill', ['/PID', String(ps.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => ps.kill());
      return;
    } catch {
      /* fallback */
    }
  }
  try {
    ps.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
}

/** 供 core/powershell 调用的统一入口：默认从宿主设置读取级别（默认 L1），L1/L2 走原生 OS 沙箱。 */
export async function runSandboxShell(input: RunShellLikeInput): Promise<RunShellLikeResult> {
  const settings = getSandboxHostSettings();
  const level: SandboxLevel = input.level ?? settings.defaultLevel;
  if (level === 'L0' || process.platform !== 'win32') return runLegacyShell(input);
  const exec = input.resolveExec(input.command, input.shell ?? 'auto');
  if (!exec) throw new Error(`未找到可用的 ${input.shell} 本机 shell`);
  const shellKind = exec.command.toLowerCase().includes('bash') ? 'bash' : exec.command.toLowerCase().includes('cmd') ? 'cmd' : 'powershell';
  const executor = new OsSandboxedExecutor();
  const r = await executor.execute({
    kind: level === 'L1' ? 'process' : 'shell',
    command: level === 'L1' ? exec.command : input.command,
    argv: level === 'L1' ? exec.args : undefined,
    shellKind: shellKind === 'bash' ? 'bash' : shellKind === 'cmd' ? 'cmd' : 'powershell',
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    sandboxLevel: level,
    envMode: input.isolated ? 'strict-allowlist' : settings.envMode,
    maxOutputBytes: input.streamCap,
    sessionKey: input.sessionKey ?? input.cwd,
    limits: { maxJobMemoryBytes: settings.maxJobMemoryBytes, maxActiveProcesses: settings.maxActiveProcesses },
    signal: input.signal,
  });
  if (r.timedOut) throw new Error(`命令执行超时（${input.timeoutMs / 1000}s），已终止`);
  if (r.cancelled) throw (input.signal?.reason instanceof Error ? input.signal.reason : new Error('命令已取消'));
  return { code: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated, denied: r.denied };
}
