// sandbox/process-runner.ts —— 一次性外部命令通用沙箱执行桥（无 Node IPC 依赖的命令行子进程）
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeEnvForSandbox } from './env-policy';
import { getSandboxHostSettings } from './host-service';
import { verifyHelperBinary, OsSandboxedExecutor } from './sandboxed-executor';
import type { SandboxDeniedInfo, SandboxEnvMode, SandboxLevel } from './types';

export interface RunProcessInput {
  command: string;
  argv: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  level?: SandboxLevel;
  envMode?: SandboxEnvMode;
  maxStdoutChars?: number;
  maxStderrChars?: number;
  onStdoutLine?: (line: string) => boolean | void;
  legacyEnv?: () => NodeJS.ProcessEnv;
  sessionKey?: string;
}

export interface ProcessRunResult {
  code: number;
  stdout: string;
  stderr: string;
  earlyStopped: boolean;
  timedOut: boolean;
  cancelled: boolean;
  sandboxLevel: SandboxLevel;
  denied?: SandboxDeniedInfo;
}

interface CollectState {
  stdout: string;
  stderr: string;
  lineBuf: string;
  earlyStopped: boolean;
  timedOut: boolean;
  cancelled: boolean;
}

function createState(): CollectState {
  return { stdout: '', stderr: '', lineBuf: '', earlyStopped: false, timedOut: false, cancelled: false };
}

function consumeStdoutChunk(st: CollectState, text: string, input: RunProcessInput, requestStop: () => void): void {
  if (!st.earlyStopped) {
    st.lineBuf += text;
    let nl = st.lineBuf.indexOf('\n');
    while (nl >= 0) {
      const line = st.lineBuf.slice(0, nl).replace(/\r$/, '');
      st.lineBuf = st.lineBuf.slice(nl + 1);
      if (input.onStdoutLine && input.onStdoutLine(line) === true) {
        st.earlyStopped = true;
        requestStop();
        break;
      }
      nl = st.lineBuf.indexOf('\n');
    }
  }
  const cap = input.maxStdoutChars ?? 1_000_000;
  if (st.stdout.length < cap) st.stdout += text.slice(0, cap - st.stdout.length);
}

function killChildTree(child: ReturnType<typeof spawn>): void {
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'));
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
}

function runLegacyProcess(input: RunProcessInput, level: SandboxLevel): Promise<ProcessRunResult> {
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(input.signal.reason instanceof Error ? input.signal.reason : new Error('命令已取消'));
      return;
    }
    const child = spawn(input.command, input.argv, {
      cwd: input.cwd,
      windowsHide: true,
      shell: false,
      env: input.legacyEnv ? input.legacyEnv() : undefined,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const st = createState();
    let settled = false;
    const stop = () => {
      if (!settled) killChildTree(child);
    };
    const timer = setTimeout(() => {
      if (settled || st.timedOut) return;
      st.timedOut = true;
      stop();
    }, input.timeoutMs);
    const onAbort = () => {
      if (settled || st.cancelled) return;
      st.cancelled = true;
      stop();
    };
    const cleanup = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => consumeStdoutChunk(st, d.toString('utf8'), input, stop));
    child.stderr?.on('data', (d: Buffer) => {
      const cap = input.maxStderrChars ?? 4_000;
      if (st.stderr.length < cap) st.stderr += d.toString('utf8').slice(0, cap - st.stderr.length);
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (st.lineBuf && !st.earlyStopped) input.onStdoutLine?.(st.lineBuf);
      resolve({ code: code ?? -1, stdout: st.stdout, stderr: st.stderr, earlyStopped: st.earlyStopped, timedOut: st.timedOut, cancelled: st.cancelled, sandboxLevel: level });
    });
    if (input.signal?.aborted) onAbort();
  });
}

async function runNativeSandboxProcess(input: RunProcessInput, level: SandboxLevel): Promise<ProcessRunResult> {
  const settings = getSandboxHostSettings();
  const exec = new OsSandboxedExecutor().execute({
    kind: 'process',
    command: input.command,
    argv: input.argv,
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    sandboxLevel: level,
    envMode: input.envMode ?? settings.envMode,
    sessionKey: input.sessionKey ?? input.cwd,
    maxOutputBytes: 64 * 1024 * 1024,
    limits: { maxJobMemoryBytes: settings.maxJobMemoryBytes, maxActiveProcesses: settings.maxActiveProcesses },
    signal: input.signal,
  });
  const st = createState();
  const requestStop = () => exec.cancel('process-runner-stop');
  const abortListener = () => exec.cancel('external-abort');
  input.signal?.addEventListener('abort', abortListener, { once: true });
  try {
    for await (const chunk of exec) {
      if (chunk.stream === 'stdout') consumeStdoutChunk(st, chunk.text, input, requestStop);
      else {
        const cap = input.maxStderrChars ?? 4_000;
        if (st.stderr.length < cap) st.stderr += chunk.text.slice(0, cap - st.stderr.length);
      }
      if (st.earlyStopped || input.signal?.aborted) break;
    }
    const res = await (st.earlyStopped
      ? Promise.race([
          exec.catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 1_500).unref()),
        ])
      : exec);
    if (st.lineBuf && !st.earlyStopped) input.onStdoutLine?.(st.lineBuf);
    return {
      code: res?.code ?? 0,
      stdout: st.stdout,
      stderr: st.stderr || (res?.stderr ?? '').slice(0, input.maxStderrChars ?? 4_000),
      earlyStopped: st.earlyStopped,
      timedOut: res?.timedOut ?? false,
      cancelled: ((res?.cancelled ?? false) || Boolean(input.signal?.aborted)) && !st.earlyStopped,
      sandboxLevel: res?.sandboxLevel ?? level,
      denied: res?.denied,
    };
  } finally {
    input.signal?.removeEventListener('abort', abortListener);
    exec.cancel('process-runner-finished');
  }
}

/** 统一外部命令入口：默认按宿主沙箱设置与 processSandboxEnabled 决定走 L1/L2 原生沙箱或 L0 兼容执行。 */
export async function runSandboxedProcess(input: RunProcessInput): Promise<ProcessRunResult> {
  const settings = getSandboxHostSettings();
  const level: SandboxLevel = input.level ?? settings.defaultLevel;
  const useNative = settings.processSandboxEnabled && level !== 'L0' && process.platform === 'win32';
  return useNative ? runNativeSandboxProcess(input, level) : runLegacyProcess(input, useNative ? level : 'L0');
}

export interface BackgroundSandboxSpawn {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  statusFile: string;
}

/** 后台 CommandProcesses 沙箱包装：严格脱敏 env（不泄漏宿主密钥）、宿主限额参数、每进程独立临时 StatusFile。 */
export function buildBackgroundSandboxSpawn(shellArgs: string[], cwd: string): BackgroundSandboxSpawn {
  const v = verifyHelperBinary();
  if (!v.ok) throw new Error(`SANDBOX_HELPER_UNAVAILABLE: ${v.error}`);
  const settings = getSandboxHostSettings();
  const statusFile = join(tmpdir(), `mh-bg-sb-${randomUUID()}.json`);
  const spec = {
    Command: 'powershell.exe',
    Args: shellArgs,
    Cwd: cwd,
    LowIntegrity: false,
    MaxJobMemoryBytes: settings.maxJobMemoryBytes,
    MaxActiveProcesses: settings.maxActiveProcesses,
    StatusFile: statusFile,
  };
  return {
    file: v.path,
    args: [],
    env: { ...sanitizeEnvForSandbox({ base: process.env, mode: settings.envMode }), MH_SANDBOX_SPEC_B64: Buffer.from(JSON.stringify(spec)).toString('base64') },
    statusFile,
  };
}
