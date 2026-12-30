/**
 * server/acp/stdio-jsonrpc.ts —— ACP 规范双向 JSON-RPC 2.0 换行分隔流传输（stdin/stdout 或任意流）
 * 协议纯净：output 仅写 JSON-RPC 报文，诊断日志一律走 stderr。
 */
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface JsonRpcPeerHandlers {
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  onNotification: (method: string, params: Record<string, unknown>) => void;
  onClose?: () => void;
}

export class JsonRpcLinePeer {
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private disposed = false;
  private readonly decoder = new StringDecoder('utf8');
  private readonly onData = (chunk: Buffer | string) => this.feed(typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
  private readonly onEnd = () => this.dispose();

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly handlers: JsonRpcPeerHandlers,
    private readonly maxLineChars = 8 * 1024 * 1024,
  ) {
    this.input.on('data', this.onData);
    this.input.on('end', this.onEnd);
    this.input.on('close', this.onEnd);
  }

  private writeMessage(msg: Record<string, unknown>): void {
    if (this.disposed) return;
    this.output.write(`${JSON.stringify(msg)}\n`);
  }

  private feed(text: string): void {
    this.buffer += text;
    if (this.buffer.length > this.maxLineChars) {
      process.stderr.write('[acp] 单条报文超过安全长度上限，断开连接\n');
      this.dispose();
      return;
    }
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.dispatchLine(line);
      idx = this.buffer.indexOf('\n');
    }
  }

  private dispatchLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (typeof msg.method === 'string') {
      if (msg.id !== undefined && msg.id !== null) void this.handleIncomingRequest(msg);
      else this.handlers.onNotification(msg.method, (msg.params as Record<string, unknown>) ?? {});
      return;
    }
    if (typeof msg.id === 'number') this.resolveIncomingResponse(msg);
  }

  private async handleIncomingRequest(msg: Record<string, unknown>): Promise<void> {
    const id = msg.id as number;
    const method = msg.method as string;
    try {
      const result = await this.handlers.onRequest(method, (msg.params as Record<string, unknown>) ?? {});
      this.writeMessage({ jsonrpc: '2.0', id, result: result ?? {} });
    } catch (err) {
      const code = typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -32603;
      const message = err instanceof Error ? err.message : String(err);
      this.writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
    }
  }

  private resolveIncomingResponse(msg: Record<string, unknown>): void {
    const call = this.pending.get(msg.id as number);
    if (!call) return;
    this.pending.delete(msg.id as number);
    clearTimeout(call.timer);
    if (msg.error && typeof msg.error === 'object') {
      const e = msg.error as { message?: unknown };
      call.reject(new Error(typeof e.message === 'string' ? e.message : 'ACP peer 返回错误'));
    } else {
      call.resolve(msg.result);
    }
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.writeMessage({ jsonrpc: '2.0', method, params });
  }

  request<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 300_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP 请求超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
    this.input.off('close', this.onEnd);
    for (const [, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new Error('ACP 连接已关闭'));
    }
    this.pending.clear();
    this.handlers.onClose?.();
  }
}
