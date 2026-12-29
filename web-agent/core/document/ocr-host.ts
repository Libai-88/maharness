/**
 * 宿主进程侧 OCR 管理：OcrConfig 类型、模型目录解析、常驻 OCR 子进程监督
 * （串行调度、超时/取消即杀进程并自动重建、空闲 120s 自动回收内存）
 * 以及管理员外部 OCR 命令执行器（从 index.ts 原样迁出以保持兼容）。
 */
import { type ChildProcess, fork, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { buildProcessEnv } from '../../kernel/core-sdk/plugins';

export interface OcrConfig {
  command?: string;
  args?: string[];
  /** 扫描版 PDF 渲染命令；支持 {input} 与 {outDir} 占位符。 */
  pdfCommand?: string;
  pdfArgs?: string[];
  timeoutMs?: number;
  maxChars?: number;
  /** 引擎选择：auto（默认，优先已安装的内置模型，其次外部命令）/ builtin / external。 */
  engine?: 'auto' | 'builtin' | 'external';
  /** 自定义本地模型目录（需包含官方 4 个模型/字典文件，SHA-256 已匹配）。 */
  modelDir?: string;
}

export function resolveOcrModelDir(cfg: OcrConfig, dataDir?: string): string | undefined {
  if (cfg.modelDir?.trim()) return resolve(cfg.modelDir.trim());
  return dataDir ? join(resolve(dataDir), 'ocr-models') : undefined;
}

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface ChildState {
  proc: ChildProcess;
  modelDir: string;
  tail: Promise<void>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

let state: ChildState | null = null;
const pending = new Map<number, PendingJob>();
let nextId = 1;

function killChildProc(proc: ChildProcess): void {
  try {
    proc.kill('SIGKILL');
  } catch {
    // 进程已退出
  }
}

function clearIdleTimer(): void {
  if (state?.idleTimer) clearTimeout(state.idleTimer);
  if (state) state.idleTimer = undefined;
}

function scheduleIdleShutdown(): void {
  if (!state) return;
  state.idleTimer = setTimeout(() => {
    const current = state;
    state = null;
    if (current) killChildProc(current.proc);
  }, 120_000);
  state.idleTimer.unref();
}

function rejectAllPending(reason: string): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
    p.reject(new Error(reason));
  }
  pending.clear();
}

function getChild(modelDir: string): ChildState {
  if (state && state.proc.connected && state.modelDir === modelDir) {
    clearIdleTimer();
    return state;
  }
  if (state) killChildProc(state.proc);
  state = null;
  rejectAllPending('OCR 子进程已重置');
  const child = fork(new URL('./ocr-process.mjs', import.meta.url), [], {
    execArgv: ['--max-old-space-size=1024'],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  child.stderr?.resume();
  child.unref();
  const created: ChildState = { proc: child, modelDir, tail: Promise.resolve() };
  child.on('message', (msg: { id?: number; result?: unknown; error?: string }) => {
    const id = Number(msg?.id);
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    clearTimeout(job.timer);
    if (job.signal && job.onAbort) job.signal.removeEventListener('abort', job.onAbort);
    if (msg.error) job.reject(new Error(msg.error));
    else job.resolve(msg.result);
    scheduleIdleShutdown();
  });
  const onExit = () => {
    if (state?.proc === child) {
      state = null;
      rejectAllPending('OCR 引擎子进程意外退出，将在下次调用时自动重启');
    }
  };
  child.once('exit', onExit);
  child.once('error', () => onExit());
  state = created;
  return created;
}

async function executeInChild(
  childState: ChildState,
  action: 'image' | 'pdf',
  bytes: Uint8Array,
  extra: { maxPages?: number; scale?: number },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  return new Promise<unknown>((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      signal?.removeEventListener('abort', abort);
      killChildProc(childState.proc);
      reject(new Error(`内置 OCR 超时（${timeoutMs}ms），子进程已终止并将在下次重建`));
    }, timeoutMs);
    const abort = () => {
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      clearTimeout(timer);
      killChildProc(childState.proc);
      reject(new Error('OCR 已取消'));
    };
    pending.set(id, { resolve, reject, timer, signal, onAbort: abort });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      childState.proc.send({ id, action, modelDir: childState.modelDir, bytes, ...extra }, (err) => {
        if (!err) return;
        pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(new Error(`OCR 子进程通信失败: ${err.message}`));
      });
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** 通过常驻子进程串行执行内置 OCR（模型跨调用复用；超时/取消杀子进程自动重建）。 */
export async function runBuiltinOcr<T>(
  modelDir: string,
  action: 'image' | 'pdf',
  bytes: Uint8Array,
  options: { maxPages?: number; scale?: number; timeoutMs?: number } = {},
  signal?: AbortSignal,
): Promise<T> {
  const childState = getChild(modelDir);
  const timeoutMs = Math.max(10_000, Math.min(600_000, Math.floor(Number(options.timeoutMs) || 120_000)));
  let taskError: unknown;
  let output: T | undefined;
  const run = async () => {
    try {
      output = (await executeInChild(childState, action, bytes, options, timeoutMs, signal)) as T;
    } catch (error) {
      taskError = error;
    }
  };
  const next = childState.tail.then(run, run);
  childState.tail = next.catch(() => undefined);
  await next;
  if (taskError) throw taskError;
  return output as T;
}

/** 外部命令执行器（原 index.ts runCommand 原样迁移：禁 shell、参数无 shell 解释、超时 taskkill 整树）。 */
export async function runCommand(
  command: string,
  argv: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, {
      cwd,
      env: buildProcessEnv(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;
    const kill = () => {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else child.kill('SIGKILL');
    };
    const abort = () => {
      failure = new Error('OCR 已取消');
      kill();
    };
    const timer = setTimeout(() => {
      failure = new Error(`外部命令超时（${timeoutMs}ms）`);
      kill();
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 1_000_000) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4_000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (failure) reject(failure);
      else resolve({ stdout, stderr, code });
    });
  });
}

export function closeBuiltinOcr(): void {
  clearIdleTimer();
  const current = state;
  state = null;
  rejectAllPending('OCR 子进程已主动关闭');
  if (current) killChildProc(current.proc);
}
