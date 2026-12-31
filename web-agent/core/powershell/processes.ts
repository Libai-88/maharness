import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { ToolContext } from '../../kernel/plugin-api';
import { buildBackgroundSandboxSpawn } from '../../sandbox/process-runner';
import { getSandboxHostSettings } from '../../sandbox/host-service';

type CmdStatus = 'running' | 'stopping' | 'exited' | 'cancelled' | 'failed';
interface CommandState {
  id: string;
  owner: string;
  status: CmdStatus;
  exitCode: number | null;
  output: string;
  error?: string;
  outputLimited?: boolean;
}
let bgSandboxOverride: boolean | null = null;
export function setBackgroundSandboxEnabled(on: boolean | null): void {
  bgSandboxOverride = on;
}
export function isBackgroundSandboxEnabled(): boolean {
  return bgSandboxOverride ?? getSandboxHostSettings().backgroundSandboxEnabled;
}
function buildBgSpawnSpec(
  command: string,
  ctx: ToolContext,
): { file: string; args: string[]; env?: NodeJS.ProcessEnv; statusFile?: string } {
  const shellArgs = ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`];
  const cwd = ctx.sandboxRoot || process.cwd();
  if (!isBackgroundSandboxEnabled() || process.platform !== 'win32') {
    return {
      file: 'powershell.exe',
      args: shellArgs,
      env: ctx.authorization?.frameworkChangeId ? isolatedProcessEnvironment() : undefined,
    };
  }
  return buildBackgroundSandboxSpawn(shellArgs, cwd);
}
export function isolatedProcessEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|COMSPEC|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\))$/i.test(key),
    ),
  );
}
export class CommandProcesses {
  private processes = new Map<string, { state: CommandState; process: ChildProcess; done: Promise<void>; stop: () => void }>();
  constructor(
    private readonly persist: (id: string, state: CommandState) => void,
    private readonly load: (id: string) => CommandState | undefined,
    private readonly capacity = 16,
    private readonly maxOutput = 4 * 1024 * 1024,
  ) {}
  private owner(ctx: ToolContext) {
    return `${ctx.tenantId ?? 'default'}:${ctx.runId ?? ctx.sessionId ?? ctx.traceId}`;
  }
  private createProcessControls(id: string, state: CommandState, proc: ReturnType<typeof spawn>) {
    const terminate = () => {
      if (proc.pid && globalThis.process.platform === 'win32')
        spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {
          proc.kill();
        });
      else proc.kill('SIGTERM');
    };
    const controls = {
      saveTimer: undefined as NodeJS.Timeout | undefined,
      terminate,
      save: () => {},
      stop: () => {},
      onData: (_d: string) => {},
    };
    controls.save = () => {
      if (controls.saveTimer) clearTimeout(controls.saveTimer);
      controls.saveTimer = undefined;
      try {
        this.persist(id, state);
      } catch {
        state.error = '命令状态保存失败，进程已请求终止；请核对实际操作结果';
        if (state.status === 'running') {
          state.status = 'stopping';
          terminate();
        }
      }
    };
    controls.stop = () => {
      if (state.status !== 'running') return;
      terminate();
      state.status = 'stopping';
      controls.save();
    };
    controls.onData = (data: string) => {
      const overLimit = data.length > this.maxOutput - state.output.length;
      state.output += data.slice(0, Math.max(0, this.maxOutput - state.output.length));
      if (overLimit) {
        state.outputLimited = true;
        state.error = `输出达到容量上限（${this.maxOutput} 字符），进程已请求终止`;
        controls.stop();
      }
      if (!controls.saveTimer) {
        controls.saveTimer = setTimeout(controls.save, 100);
        controls.saveTimer.unref();
      }
    };
    return controls;
  }

  start(command: string, ctx: ToolContext) {
    if (ctx.signal?.aborted) throw new Error('任务已取消');
    if (this.processes.size >= this.capacity) throw new Error(`后台进程容量已满（${this.capacity}）`);
    const id = randomUUID();
    const state: CommandState = { id, owner: this.owner(ctx), status: 'running', exitCode: null, output: '' };
    const sp = buildBgSpawnSpec(command, ctx);
    const process = spawn(sp.file, sp.args, { cwd: ctx.sandboxRoot, windowsHide: true, ...(sp.env ? { env: sp.env } : {}) });
    const controls = this.createProcessControls(id, state, process);
    const save = controls.save;
    const stop = controls.stop;
    process.stdout?.setEncoding('utf8');
    process.stderr?.setEncoding('utf8');
    process.stdout?.on('data', controls.onData);
    process.stderr?.on('data', controls.onData);
    const done = new Promise<void>((resolve) => {
      process.once('error', (error) => {
        state.status = 'failed';
        state.error = error.message;
        save();
      });
      process.once('close', (code) => {
        state.exitCode = code;
        state.status =
          state.status === 'stopping'
            ? state.outputLimited
              ? 'failed'
              : 'cancelled'
            : state.status === 'failed'
              ? 'failed'
              : code === 0
                ? 'exited'
                : 'failed';
        ctx.runSignal?.removeEventListener('abort', stop);
        if (sp.statusFile) rmSync(sp.statusFile, { force: true });
        save();
        this.processes.delete(id);
        resolve();
      });
    });
    this.processes.set(id, { state, process, done, stop });
    ctx.runSignal?.addEventListener('abort', stop, { once: true });
    if (ctx.runSignal?.aborted) stop();
    save();
    return { id, status: state.status };
  }
  read(id: string, ctx: ToolContext, offset = 0, limit = 8000) {
    if (!/^[\da-f-]{36}$/.test(id)) throw new Error('命令不存在');
    const live = this.processes.get(id);
    const state = live?.state ?? this.load(id);
    if (!state || state.owner !== this.owner(ctx)) throw new Error('命令不存在');
    const start = Math.max(0, Math.min(state.output.length, Math.floor(offset)));
    const end = Math.min(state.output.length, start + Math.max(1, Math.min(16000, Math.floor(limit))));
    return {
      id,
      status: !live && (state.status === 'running' || state.status === 'stopping') ? 'interrupted' : state.status,
      exitCode: state.exitCode,
      error: state.error,
      outputLimited: !!state.outputLimited,
      output: state.output.slice(start, end),
      offset: start,
      nextOffset: end,
      length: state.output.length,
      truncated: end < state.output.length || !!state.outputLimited,
    };
  }
  async wait(id: string, ctx: ToolContext, timeoutMs: number) {
    this.read(id, ctx);
    const live = this.processes.get(id);
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      if (ctx.signal?.aborted) throw new Error('等待已取消；命令状态可重新查询');
      if (live)
        await Promise.race([
          live.done,
          new Promise<void>((resolve, reject) => {
            timer = setTimeout(resolve, Math.min(10000, Math.max(0, timeoutMs)));
            onAbort = () => reject(new Error('等待已取消；命令状态可重新查询'));
            ctx.signal?.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) ctx.signal?.removeEventListener('abort', onAbort);
    }
    return this.read(id, ctx);
  }
  cancel(id: string, ctx: ToolContext) {
    this.read(id, ctx);
    this.processes.get(id)?.stop();
    return this.read(id, ctx);
  }
  stopAll() {
    for (const command of this.processes.values()) command.stop();
  }
}
