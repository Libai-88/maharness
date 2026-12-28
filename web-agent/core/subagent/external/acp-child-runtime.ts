// core/subagent/external/acp-child-runtime.ts —— ACP 子进程生命周期与传输接线。
// 负责 spawn、stderr/协议噪音有界收集、取消宽限（先 session/cancel 再终止进程树）与退出分类；
// 会话握手与结果解释留在 acp-session.ts，调度与重试留在 acp-adapter.ts。
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { AcpMethodError, AcpRpcError, AcpTransport } from './acp-protocol';
import { boundedAppend, sanitizedEnv, terminate } from './local-engine-process';
import { failedEngineResult } from './local-engine-result';
import { classifyNonzeroExit } from './local-engine-utils';
import { absorbUpdate, selectPermissionOutcome, type AcpAttemptContext, type AcpSessionState } from './acp-session';
import type { ExternalAgentResult } from './types';

const CANCEL_GRACE_MS = 150;

export interface AcpChildRuntimeOptions {
  command: string;
  args: string[];
  allowWrite: boolean;
  context: AcpAttemptContext;
  onExit: (result: ExternalAgentResult) => void;
}

export class AcpChildRuntime {
  readonly transport: AcpTransport;
  readonly state: AcpSessionState = { chunks: [], costStatus: 'unknown' };
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly context: AcpAttemptContext;
  private readonly onExit: (result: ExternalAgentResult) => void;
  private stderr = '';
  private protocolText = '';
  private settled = false;
  private aborting = false;
  private abortTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: AcpChildRuntimeOptions) {
    this.context = options.context;
    this.onExit = options.onExit;
    this.child = spawn(options.command, options.args, {
      cwd: options.context.request.workspace,
      env: sanitizedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    this.transport = new AcpTransport(this.child, {
      onNotification: (method, params) => {
        if (method === 'session/update') absorbUpdate(this.state, params);
      },
      onRequest: async (method, params) => {
        if (method === 'session/request_permission') {
          return selectPermissionOutcome(params, options.context.request.mode, options.allowWrite);
        }
        throw new AcpMethodError(-32601, `客户端未启用 ACP 能力：${method}`);
      },
      onProtocolIssue: (reason) => {
        this.protocolText = boundedAppend(this.protocolText, Buffer.from(reason), 4096);
      },
    });
  }

  start(): void {
    const { signal, started, queueWaitMs } = this.context;
    signal.addEventListener('abort', this.onAbort, { once: true });
    this.child.on('error', (error) => this.finish(failedEngineResult('spawn_error', error.message, Date.now() - started, { queueWaitMs })));
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr = boundedAppend(this.stderr, chunk);
    });
    this.child.on('close', (code) => this.handleClose(code));
    if (signal.aborted) this.onAbort();
  }

  private readonly onAbort = () => {
    if (this.aborting || this.settled) return;
    this.aborting = true;
    if (this.state.sessionId) this.transport.notify('session/cancel', { sessionId: this.state.sessionId });
    // 给代理一个短窗口响应 session/cancel（回复 stopReason=cancelled），随后强制结束子进程树。
    this.abortTimer = setTimeout(
      () => {
        terminate(this.child);
        this.finish(this.abortedResult());
      },
      this.state.sessionId ? CANCEL_GRACE_MS : 10,
    );
  };

  readonly finish = (result: ExternalAgentResult) => {
    if (this.settled) return;
    this.settled = true;
    if (this.abortTimer) clearTimeout(this.abortTimer);
    this.context.signal.removeEventListener('abort', this.onAbort);
    this.transport.failPending(new AcpRpcError('closed', 'ACP 会话已结束'));
    try {
      this.child.stdin.end();
    } catch {
      /* 输入管道可能已关闭 */
    }
    const killTimer = setTimeout(() => terminate(this.child), CANCEL_GRACE_MS);
    killTimer.unref?.();
    this.onExit(result);
  };

  private abortedResult(): ExternalAgentResult {
    const { started, isTimedOut, queueWaitMs } = this.context;
    return isTimedOut()
      ? failedEngineResult('timeout', '外部代理执行超时', Date.now() - started, { queueWaitMs })
      : failedEngineResult('cancelled', '外部代理已取消', Date.now() - started, { cancelled: true, queueWaitMs });
  }

  private handleClose(code: number | null): void {
    if (this.settled) return;
    const { started, isTimedOut, queueWaitMs } = this.context;
    if (this.aborting) {
      this.finish(this.abortedResult());
      return;
    }
    if (isTimedOut()) {
      this.finish(failedEngineResult('timeout', '外部代理执行超时', Date.now() - started, { queueWaitMs }));
      return;
    }
    if (code !== 0) {
      const classified = classifyNonzeroExit(`${this.protocolText}\n${this.state.chunks.join('')}`, this.stderr);
      const detail = [this.stderr.trim(), this.protocolText.trim()].filter(Boolean).join(' | ').slice(0, 200);
      this.finish(
        failedEngineResult(classified.failure, `外部代理退出码 ${code}${detail ? `: ${detail}` : ''}`, Date.now() - started, {
          exitCode: code,
          queueWaitMs,
          ...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
        }),
      );
      return;
    }
    this.finish(failedEngineResult('invalid_output', 'ACP 子进程在会话完成前退出', Date.now() - started, { exitCode: code, queueWaitMs }));
  }
}
