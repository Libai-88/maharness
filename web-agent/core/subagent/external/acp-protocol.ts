// core/subagent/external/acp-protocol.ts —— Agent Client Protocol (ACP v1) JSON-RPC 2.0 stdio 传输层。
// 只处理单机子进程管道上的行分隔 JSON-RPC：请求/响应/通知/代理侧请求；不做任何网络或跨主机通信。
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export type AcpErrorKind = 'rpc' | 'timeout' | 'closed' | 'aborted';

export class AcpRpcError extends Error {
  constructor(
    readonly kind: AcpErrorKind,
    message: string,
    readonly code = 0,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AcpRpcError';
  }
}

/** 客户端回复代理请求时抛出的 JSON-RPC 错误（如 -32601 method not found）。 */
export class AcpMethodError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AcpMethodError';
  }
}

export interface AcpTransportHandlers {
  onNotification(method: string, params: unknown): void;
  onRequest(method: string, params: unknown): Promise<unknown>;
  onProtocolIssue?(reason: string, line: string): void;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: AcpRpcError) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

const MAX_LINE_BUFFER = 2 * 1024 * 1024;

function parseRpcError(raw: unknown): AcpRpcError {
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    const code = typeof record.code === 'number' ? record.code : -32000;
    const message = typeof record.message === 'string' ? record.message : 'ACP 代理返回未知错误';
    return new AcpRpcError('rpc', message, code, record.data);
  }
  return new AcpRpcError('rpc', 'ACP 代理返回非法错误对象', -32000);
}

export class AcpTransport {
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private buffer = '';
  private closed = false;
  private readonly onData = (chunk: Buffer) => this.handleData(chunk);
  private readonly onStdoutError = (error: Error) => this.failPending(new AcpRpcError('closed', `ACP 管道错误：${error.message}`));
  /** 收到但无法解析的协议行计数（用于将非 ACP 输出归类为 invalid_output）。 */
  protocolIssues: string[] = [];

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly handlers: AcpTransportHandlers,
  ) {
    child.stdout.on('data', this.onData);
    child.stdout.on('error', this.onStdoutError);
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new AcpRpcError('closed', 'ACP 连接已关闭'));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingCall = { resolve, reject };
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new AcpRpcError('timeout', `ACP 请求超时：${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      if (!this.write({ jsonrpc: '2.0', id, method, params: params ?? {} })) {
        this.settlePending(id, new AcpRpcError('closed', 'ACP 输入管道不可写'));
      }
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.write({ jsonrpc: '2.0', method, params: params ?? {} });
  }

  /** 断开传输并拒绝所有未决请求；幂等。 */
  failPending(error: AcpRpcError): void {
    if (this.closed) return;
    this.closed = true;
    this.child.stdout.removeListener('data', this.onData);
    this.child.stdout.removeListener('error', this.onStdoutError);
    for (const [id, call] of this.pending) {
      if (call.timer) clearTimeout(call.timer);
      call.reject(error);
      this.pending.delete(id);
    }
  }

  private write(message: Record<string, unknown>): boolean {
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private settlePending(id: number, error: AcpRpcError): void {
    const call = this.pending.get(id);
    if (!call) return;
    if (call.timer) clearTimeout(call.timer);
    this.pending.delete(id);
    call.reject(error);
  }

  private handleData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    if (this.buffer.length > MAX_LINE_BUFFER) {
      this.recordIssue('stdout 行缓冲超过上限');
      this.buffer = '';
      return;
    }
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleLine(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private recordIssue(reason: string, line = ''): void {
    this.protocolIssues.push(reason);
    if (this.protocolIssues.length > 20) this.protocolIssues.shift();
    this.handlers.onProtocolIssue?.(reason, line);
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.recordIssue('stdout 包含非 JSON 行（ACP 要求 stdout 仅输出 JSON-RPC）', line.slice(0, 200));
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.recordIssue('JSON-RPC 消息必须是对象', line.slice(0, 200));
      return;
    }
    const message = parsed as RpcMessage;
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) void this.handleAgentRequest(message.id, message.method, message.params);
      else this.handlers.onNotification(message.method, message.params);
      return;
    }
    this.handleResponse(message);
  }

  private handleResponse(message: RpcMessage): void {
    if (typeof message.id !== 'number') {
      this.recordIssue('响应缺少数字 id', JSON.stringify(message).slice(0, 200));
      return;
    }
    const call = this.pending.get(message.id);
    if (!call) return;
    if (call.timer) clearTimeout(call.timer);
    this.pending.delete(message.id);
    if (message.error !== undefined) call.reject(parseRpcError(message.error));
    else call.resolve(message.result);
  }

  private async handleAgentRequest(id: unknown, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.handlers.onRequest(method, params);
      this.write({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (error) {
      const rpcError =
        error instanceof AcpMethodError
          ? { code: error.code, message: error.message, ...(error.data !== undefined ? { data: error.data } : {}) }
          : { code: -32603, message: error instanceof Error ? error.message : String(error) };
      this.write({ jsonrpc: '2.0', id, error: rpcError });
    }
  }
}
