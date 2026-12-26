import { spawn, type ChildProcess } from 'node:child_process';
import type { ExternalAgentAdapter, ExternalAgentConfig, ExternalAgentResult, ExternalAgentRunRequest, ExternalAgentUsage } from './types';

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

function failedResult(
  failure: 'timeout' | 'cancelled' | 'spawn_error' | 'nonzero_exit' | 'invalid_output',
  error: string,
  durationMs: number,
  extra: { exitCode?: number | null; cancelled?: boolean } = {},
): ExternalAgentResult {
  return {
    ok: false,
    failure,
    error,
    costStatus: 'unknown',
    durationMs,
    cancelled: extra.cancelled ?? false,
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
  };
}

function closeResult(code: number | null, stdout: string, stderr: string, started: number): ExternalAgentResult {
  const durationMs = Date.now() - started;
  const parsed = parseLastJsonLine(stdout);
  if (code !== 0) {
    return failedResult('nonzero_exit', `外部代理退出码 ${code}${stderr ? `: ${stderr.slice(0, 200)}` : ''}`, durationMs, {
      exitCode: code,
    });
  }
  if (!parsed || typeof parsed.answer !== 'string') {
    return failedResult('invalid_output', '外部代理未返回合法 JSON 结果', durationMs, { exitCode: code });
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
  };
}

export class JsonlExternalAgentAdapter implements ExternalAgentAdapter {
  readonly protocol = 'jsonl' as const;
  readonly id: string;
  readonly displayName: string;
  readonly timeoutMs: number;
  readonly allowWrite: boolean;

  constructor(private readonly config: ExternalAgentConfig) {
    this.id = config.id;
    this.displayName = config.displayName ?? config.id;
    this.timeoutMs = Math.max(1000, Math.min(600_000, Math.floor(config.timeoutMs ?? 120_000)));
    this.allowWrite = config.allowWrite === true;
  }

  run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult> {
    const started = Date.now();
    if (!request.objective.trim()) {
      return Promise.resolve(failedResult('invalid_output', '目标不能为空', 0));
    }
    return new Promise((resolve) => {
      const child = spawn(this.config.command, this.config.args ?? [], {
        cwd: request.workspace,
        env: sanitizedEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: ExternalAgentResult) => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        request.signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => {
        terminate(child);
        finish(failedResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true }));
      };
      timeout = setTimeout(
        () => {
          terminate(child);
          finish(failedResult('timeout', '外部代理执行超时', Date.now() - started));
        },
        Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs),
      );
      request.signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', (error) => finish(failedResult('spawn_error', error.message, Date.now() - started)));
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = boundedAppend(stdout, chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = boundedAppend(stderr, chunk);
      });
      child.on('close', (code) => finish(closeResult(code, stdout, stderr, started)));
      child.stdin?.end(`${JSON.stringify({ objective: request.objective, mode: request.mode, workspace: request.workspace })}\n`);
    });
  }
}
