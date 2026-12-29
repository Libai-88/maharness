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
  /** 空闲保留子进程毫秒数（0=队列耗尽即停不留常驻，默认 120_000，上限 600_000）。 */
  idleMs?: number;
}

export const DEFAULT_OCR_IDLE_MS = 120_000;

export function resolveOcrIdleMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 600_000) return DEFAULT_OCR_IDLE_MS;
  return value;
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
  idleMs: number;
  idleDeadline: number;
  lastRssBytes: number;
  activeTasks: number;
  jobsCompleted: number;
  startedAt: number;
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
  if (state) {
    state.idleTimer = undefined;
    state.idleDeadline = 0;
  }
}

/** 仅在队列中无活跃任务时调度空闲回收；idleMs=0 时立即杀掉子进程实现“用完即停”。 */
function scheduleIdleShutdown(): void {
  const current = state;
  if (!current || current.activeTasks > 0 || current.idleTimer) return;
  if (current.idleMs <= 0) {
    closeBuiltinOcr();
    return;
  }
  current.idleDeadline = Date.now() + current.idleMs;
  current.idleTimer = setTimeout(() => {
    const target = state;
    if (!target || target.activeTasks > 0 || pending.size > 0) return;
    state = null;
    target.idleTimer = undefined;
    killChildProc(target.proc);
  }, current.idleMs);
  current.idleTimer.unref();
}

function rejectAllPending(reason: string): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
    p.reject(new Error(reason));
  }
  pending.clear();
}

function getChild(modelDir: string, idleMs: number): ChildState {
  if (state?.proc.connected && state.modelDir === modelDir) {
    state.idleMs = idleMs;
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
  const created: ChildState = {
    proc: child,
    modelDir,
    tail: Promise.resolve(),
    idleMs,
    idleDeadline: 0,
    lastRssBytes: 0,
    activeTasks: 0,
    jobsCompleted: 0,
    startedAt: Date.now(),
  };
  child.on('message', (msg: { id?: number; result?: unknown; error?: string; rss?: number }) => {
    const id = Number(msg?.id);
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    clearTimeout(job.timer);
    if (job.signal && job.onAbort) job.signal.removeEventListener('abort', job.onAbort);
    if (state?.proc === child && typeof msg.rss === 'number' && msg.rss > 0) state.lastRssBytes = msg.rss;
    if (msg.error) job.reject(new Error(msg.error));
    else {
      if (state?.proc === child) state.jobsCompleted += 1;
      job.resolve(msg.result);
    }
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
  options: { maxPages?: number; scale?: number; timeoutMs?: number; idleMs?: number } = {},
  signal?: AbortSignal,
): Promise<T> {
  const childState = getChild(modelDir, resolveOcrIdleMs(options.idleMs));
  const timeoutMs = Math.max(10_000, Math.min(600_000, Math.floor(Number(options.timeoutMs) || 120_000)));
  childState.activeTasks += 1;
  let taskError: unknown;
  let output: T | undefined;
  const run = async () => {
    try {
      output = (await executeInChild(childState, action, bytes, options, timeoutMs, signal)) as T;
    } catch (error) {
      taskError = error;
    } finally {
      childState.activeTasks = Math.max(0, childState.activeTasks - 1);
      if (state === childState) scheduleIdleShutdown();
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

export interface OcrRuntimeStatus {
  /** stopped=未运行（0 内存占用）/ idle=空闲常驻中 / busy=正在识别或排队 */
  state: 'stopped' | 'idle' | 'busy';
  running: boolean;
  pid: number | null;
  modelDir: string | null;
  /** 最近一次任务回包时子进程自报的 RSS（纯内存读取，不拉起 tasklist 等外部命令）。 */
  rssBytes: number;
  rssMb: number;
  activeJobs: number;
  jobsCompleted: number;
  idleMs: number | null;
  idleRemainingMs: number | null;
  startedAt: number | null;
}

/** O(1) 纯内存快照：不触碰磁盘、不 spawn 外部命令，供 capabilities 与状态卡片零负担读取。 */
export function getBuiltinOcrRuntime(): OcrRuntimeStatus {
  const current = state;
  if (!current?.proc.connected) {
    return {
      state: 'stopped',
      running: false,
      pid: null,
      modelDir: null,
      rssBytes: 0,
      rssMb: 0,
      activeJobs: 0,
      jobsCompleted: 0,
      idleMs: null,
      idleRemainingMs: null,
      startedAt: null,
    };
  }
  const busy = current.activeTasks > 0 || pending.size > 0;
  const idleRemainingMs = busy || !current.idleTimer || current.idleMs <= 0 ? null : Math.max(0, current.idleDeadline - Date.now());
  return {
    state: busy ? 'busy' : 'idle',
    running: true,
    pid: current.proc.pid ?? null,
    modelDir: current.modelDir,
    rssBytes: current.lastRssBytes,
    rssMb: Math.round((current.lastRssBytes / (1024 * 1024)) * 10) / 10,
    activeJobs: current.activeTasks,
    jobsCompleted: current.jobsCompleted,
    idleMs: current.idleMs,
    idleRemainingMs,
    startedAt: current.startedAt,
  };
}
