// core/subagent/external/process-adapter.ts —— 单机 CLI 引擎适配器（JSONL 协议 + 本地并发治理）。
import { spawn, type ChildProcess } from 'node:child_process';
import { LocalEngineScheduler, EngineQueueError, type EngineLease } from './local-engine-scheduler';
import { classifyNonzeroExit, clampEngineInt, resolveLocalExecutable } from './local-engine-utils';
import type {
  EngineAdapter,
  EngineProbeResult,
  EngineRuntimeStatus,
  ExternalAgentConfig,
  ExternalAgentFailure,
  ExternalAgentResult,
  ExternalAgentRunRequest,
  ExternalAgentUsage,
} from './types';

const MAX_OUTPUT = 256 * 1024;
const ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL'];

function sanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function terminate(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function boundedAppend(current: string, chunk: Buffer): string {
  if (current.length >= MAX_OUTPUT) return current;
  return (current + chunk.toString('utf8')).slice(0, MAX_OUTPUT);
}

function parseUsage(value: unknown): { usage?: ExternalAgentUsage; costStatus: 'reported' | 'unknown' } {
  if (!value || typeof value !== 'object') return { costStatus: 'unknown' };
  const raw = value as Record<string, unknown>;
  const pick = (key: string) => (typeof raw[key] === 'number' && Number.isFinite(raw[key]) ? (raw[key] as number) : undefined);
  const inputTokens = pick('inputTokens');
  const outputTokens = pick('outputTokens');
  const costUsd = pick('costUsd');
  if (inputTokens === undefined && outputTokens === undefined && costUsd === undefined) return { costStatus: 'unknown' };
  const usage: ExternalAgentUsage = {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
  if (costUsd === undefined) return { usage, costStatus: 'unknown' };
  return { usage: { ...usage, costUsd }, costStatus: 'reported' };
}

function parseLastJsonLine(stdout: string): Record<string, unknown> | undefined {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      const parsed = JSON.parse(lines[index]) as unknown;
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      /* 非 JSON 日志行忽略，继续找上一条 */
    }
  }
  return undefined;
}

interface FailureExtra {
  exitCode?: number | null;
  cancelled?: boolean;
  queueWaitMs?: number;
  retryAfterMs?: number;
}

function failedResult(failure: ExternalAgentFailure, error: string, durationMs: number, extra: FailureExtra = {}): ExternalAgentResult {
  return {
    ok: false,
    failure,
    error,
    costStatus: 'unknown',
    durationMs,
    cancelled: extra.cancelled ?? false,
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
    ...(extra.queueWaitMs !== undefined ? { queueWaitMs: extra.queueWaitMs } : {}),
    ...(extra.retryAfterMs !== undefined ? { retryAfterMs: extra.retryAfterMs } : {}),
  };
}

function closeResult(code: number | null, stdout: string, stderr: string, started: number, queueWaitMs: number): ExternalAgentResult {
  const durationMs = Date.now() - started;
  if (code !== 0) {
    const classified = classifyNonzeroExit(stdout, stderr);
    const detail = stderr ? `: ${stderr.trim().slice(0, 200)}` : '';
    return failedResult(classified.failure, `外部代理退出码 ${code}${detail}`, durationMs, {
      exitCode: code,
      queueWaitMs,
      ...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
    });
  }
  const parsed = parseLastJsonLine(stdout);
  if (!parsed || typeof parsed.answer !== 'string') {
    return failedResult('invalid_output', '外部代理未返回合法 JSON 结果', durationMs, { exitCode: code, queueWaitMs });
  }
  const { usage, costStatus } = parseUsage(parsed.usage);
  return {
    ok: true,
    answer: parsed.answer,
    exitCode: code,
    ...(typeof parsed.sessionId === 'string' ? { externalSessionId: parsed.sessionId } : {}),
    ...(usage ? { usage } : {}),
    costStatus,
    durationMs,
    cancelled: false,
    queueWaitMs,
  };
}

interface SpawnContext {
  request: ExternalAgentRunRequest;
  started: number;
  signal: AbortSignal;
  isTimedOut: () => boolean;
  queueWaitMs: number;
  sessionId?: string;
}

export class JsonlExternalAgentAdapter implements EngineAdapter {
  readonly protocol = 'jsonl' as const;
  readonly engineVersion = 1 as const;
  readonly id: string;
  readonly displayName: string;
  readonly timeoutMs: number;
  readonly allowWrite: boolean;
  readonly maxConcurrency: number;
  readonly sessionResume: boolean;
  readonly maxRetries: number;
  readonly maxCostUsd: number;
  private readonly command: string;
  private readonly args: string[];
  private readonly scheduler: LocalEngineScheduler;
  private readonly sessionIds = new Map<string, string>();

  constructor(config: ExternalAgentConfig) {
    this.id = config.id;
    this.displayName = config.displayName ?? config.id;
    this.command = config.command;
    this.args = config.args ?? [];
    this.timeoutMs = clampEngineInt(config.timeoutMs, 120_000, 1_000, 600_000);
    this.allowWrite = config.allowWrite === true;
    this.maxConcurrency = clampEngineInt(config.maxConcurrency, 2, 1, 8);
    this.sessionResume = config.sessionResume === true;
    this.maxRetries = clampEngineInt(config.maxRetries, 0, 0, 3);
    this.maxCostUsd = typeof config.maxCostUsd === 'number' && Number.isFinite(config.maxCostUsd) ? Math.max(0, config.maxCostUsd) : 0;
    this.scheduler = new LocalEngineScheduler({
      maxConcurrency: this.maxConcurrency,
      minIntervalMs: clampEngineInt(config.minIntervalMs, 500, 0, 60_000),
      rateLimitCooldownMs: clampEngineInt(config.rateLimitCooldownMs, 60_000, 0, 600_000),
      queueLimit: clampEngineInt(config.maxQueue, 8, 0, 64),
    });
  }

  async probe(): Promise<EngineProbeResult> {
    const checkedAt = Date.now();
    const started = Date.now();
    const resolvedPath = resolveLocalExecutable(this.command);
    return {
      ok: resolvedPath !== undefined,
      engineId: this.id,
      command: this.command,
      ...(resolvedPath ? { resolvedPath } : { error: `找不到可执行文件：${this.command}` }),
      durationMs: Date.now() - started,
      checkedAt,
    };
  }

  status(): EngineRuntimeStatus {
    return this.scheduler.snapshot(this.id);
  }

  capabilities() {
    return { read: true, review: true, write: this.allowWrite, resume: this.sessionResume };
  }

  /** 失败自动重试（仅非零退出等瞬态失败）与成本上限校验。 */
  async run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult> {
    let last: ExternalAgentResult | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const result = await this.runAttempt(request);
      last = { ...result, attempts: attempt + 1 };
      if (result.ok) {
        const cost = result.usage?.costUsd;
        if (this.maxCostUsd > 0 && cost !== undefined && cost > this.maxCostUsd) {
          return {
            ...last,
            ok: false,
            answer: undefined,
            failure: 'cost_exceeded',
            error: `外部引擎本次成本 $${cost.toFixed(4)} 超过上限 $${this.maxCostUsd.toFixed(4)}`,
          };
        }
        return last;
      }
      if (result.failure !== 'nonzero_exit' || request.signal?.aborted) return last;
    }
    return last ?? failedResult('spawn_error', '外部代理未执行', 0);
  }

  private runAttempt(request: ExternalAgentRunRequest): Promise<ExternalAgentResult> {
    const started = Date.now();
    if (!request.objective.trim()) return Promise.resolve(failedResult('invalid_output', '目标不能为空', 0));
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (request.signal?.aborted) controller.abort();
    else request.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timeout = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      Math.max(1, Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs)),
    );
    const cleanup = () => {
      clearTimeout(timeout);
      request.signal?.removeEventListener('abort', onExternalAbort);
    };
    return this.runScheduled(request, started, controller.signal, () => timedOut).finally(cleanup);
  }

  private async runScheduled(
    request: ExternalAgentRunRequest,
    started: number,
    signal: AbortSignal,
    isTimedOut: () => boolean,
  ): Promise<ExternalAgentResult> {
    let lease: EngineLease;
    try {
      lease = await this.scheduler.acquire(signal);
    } catch (error) {
      if (isTimedOut()) return failedResult('timeout', '外部代理执行超时', Date.now() - started);
      if (error instanceof EngineQueueError && error.code === 'engine_busy') {
        return failedResult('engine_busy', error.message, Date.now() - started);
      }
      return failedResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true });
    }
    const settle = (result: ExternalAgentResult) => {
      this.scheduler.recordResult(result);
      if (result.ok && this.sessionResume && result.externalSessionId) {
        this.sessionIds.set(request.workspace, result.externalSessionId);
      }
      return result;
    };
    try {
      if (isTimedOut()) return settle(failedResult('timeout', '外部代理执行超时', Date.now() - started, { queueWaitMs: lease.waitedMs }));
      if (signal.aborted) {
        return settle(failedResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true, queueWaitMs: lease.waitedMs }));
      }
      const sessionId = this.sessionResume ? this.sessionIds.get(request.workspace) : undefined;
      const result = await this.spawnAndWait({
        request,
        started,
        signal,
        isTimedOut,
        queueWaitMs: lease.waitedMs,
        ...(sessionId ? { sessionId } : {}),
      });
      return settle(result);
    } finally {
      lease.release();
    }
  }

  private spawnAndWait(context: SpawnContext): Promise<ExternalAgentResult> {
    const { request, started, signal, isTimedOut, queueWaitMs, sessionId } = context;
    return new Promise((resolve) => {
      const child = spawn(this.command, this.args, {
        cwd: request.workspace,
        env: sanitizedEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result: ExternalAgentResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => {
        terminate(child);
        const timedOut = isTimedOut();
        finish(
          timedOut
            ? failedResult('timeout', '外部代理执行超时', Date.now() - started, { queueWaitMs })
            : failedResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true, queueWaitMs }),
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
      child.on('error', (error) => finish(failedResult('spawn_error', error.message, Date.now() - started, { queueWaitMs })));
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = boundedAppend(stdout, chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = boundedAppend(stderr, chunk);
      });
      child.on('close', (code) => finish(closeResult(code, stdout, stderr, started, queueWaitMs)));
      const payload: Record<string, unknown> = {
        objective: request.objective,
        mode: request.mode,
        workspace: request.workspace,
        ...(sessionId ? { sessionId } : {}),
      };
      child.stdin?.end(`${JSON.stringify(payload)}\n`);
    });
  }
}
