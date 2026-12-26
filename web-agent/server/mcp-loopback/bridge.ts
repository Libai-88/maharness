import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { handleMcpRpc, type McpRpcResponse } from '../../core/mcp/server';
import { LoopbackTurnRegistry, type LoopbackRevokeResult } from './registry';
import { exposedToolSchemas, invokeLoopbackTool } from './tools';
import type { LoopbackIssuedTurn, LoopbackToolDeps, LoopbackTurnBinding, LoopbackTurnCall } from './types';

const LOOPBACK_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;

export interface McpLoopbackBridgeOptions {
  deps: LoopbackToolDeps;
  port?: number;
  ttlMs?: number;
  now?: () => number;
}

function rpcError(code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: null, error: { code, message } };
}

function writeJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function bearerOf(header: string | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : undefined;
}

function authMessage(reason: 'unknown' | 'revoked' | 'expired' | 'invalid_credential'): string {
  if (reason === 'revoked') return 'Turn credential revoked';
  if (reason === 'expired') return 'Turn credential expired';
  return 'Unauthorized';
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        reject(new Error('BODY_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/** 进程内回桥服务：仅监听 127.0.0.1，凭据按父轮次签发、只存哈希，父轮次结束由宿主撤销并取消子任务。 */
export class McpLoopbackBridge {
  readonly registry: LoopbackTurnRegistry;
  private readonly deps: LoopbackToolDeps;
  private readonly port: number;
  private server?: Server;
  private listeningPort?: number;
  private readonly sockets = new Set<Socket>();

  constructor(options: McpLoopbackBridgeOptions) {
    this.deps = options.deps;
    this.port = options.port ?? 0;
    this.registry = new LoopbackTurnRegistry({ ttlMs: options.ttlMs, now: options.now });
  }

  get endpointHost(): string {
    return LOOPBACK_HOST;
  }

  get portInUse(): number | undefined {
    return this.listeningPort;
  }

  get baseUrl(): string | undefined {
    return this.listeningPort === undefined ? undefined : `http://${LOOPBACK_HOST}:${this.listeningPort}`;
  }

  async start(): Promise<{ host: string; port: number }> {
    if (this.server) return { host: LOOPBACK_HOST, port: this.listeningPort ?? 0 };
    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch(() => {
        if (!res.headersSent) writeJson(res, 500, rpcError(-32603, 'Internal error'));
        else res.end();
      });
    });
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      server.listen(this.port, LOOPBACK_HOST, () => {
        server.off('error', onError);
        resolve();
      });
    });
    this.server = server;
    const address = server.address();
    this.listeningPort = typeof address === 'object' && address ? address.port : undefined;
    if (this.listeningPort === undefined) throw new Error('LOOPBACK_BIND_FAILED');
    return { host: LOOPBACK_HOST, port: this.listeningPort };
  }

  /** 为父轮次签发一次性凭据；明文只在这里返回，不写入日志或磁盘。 */
  issueTurn(binding: LoopbackTurnBinding): LoopbackIssuedTurn {
    const base = this.baseUrl;
    if (!base) throw new Error('LOOPBACK_NOT_STARTED');
    const issued = this.registry.issue(binding);
    return { ...issued, endpoint: `${base}/mcp/${encodeURIComponent(issued.turnRef)}`, binding };
  }

  async revokeTurn(turnRef: string, reason: string): Promise<LoopbackRevokeResult | undefined> {
    const revoked = this.registry.revoke(turnRef, reason);
    if (!revoked) return undefined;
    await this.cancelChildren(revoked);
    return revoked;
  }

  async revokeByRun(runId: string, reason: string): Promise<LoopbackRevokeResult[]> {
    const revoked = this.registry.revokeByRun(runId, reason);
    for (const item of revoked) await this.cancelChildren(item);
    return revoked;
  }

  async revokeAll(reason: string): Promise<LoopbackRevokeResult[]> {
    const revoked = this.registry.revokeAll(reason);
    for (const item of revoked) await this.cancelChildren(item);
    return revoked;
  }

  async close(): Promise<void> {
    await this.revokeAll('server_shutdown');
    const server = this.server;
    this.server = undefined;
    this.listeningPort = undefined;
    if (!server) return;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async cancelChildren(revoked: LoopbackRevokeResult): Promise<void> {
    if (!revoked.childRunIds.length) return;
    const call: LoopbackTurnCall = {
      turnRef: revoked.turnRef,
      binding: revoked.binding,
      readOnly: revoked.readOnly,
      trackChild: () => undefined,
      children: () => revoked.childRunIds,
    };
    await Promise.allSettled(revoked.childRunIds.map((childRunId) => this.deps.cancelSubagent(childRunId, call)));
  }

  private async dispatchRpc(body: unknown, call: LoopbackTurnCall): Promise<McpRpcResponse> {
    const tools = exposedToolSchemas(call.readOnly);
    const allowlist = new Set(tools.map((tool) => tool.name));
    return handleMcpRpc(body, {
      tools,
      allowlist,
      version: '0.1.0',
      invoke: (name, args) => invokeLoopbackTool(name, args, call, this.deps),
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      writeJson(res, 405, rpcError(-32600, 'Method not allowed'), { Allow: 'POST' });
      return;
    }
    const url = new URL(req.url ?? '/', `http://${LOOPBACK_HOST}`);
    const match = /^\/mcp\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      writeJson(res, 404, rpcError(-32600, 'Not found'));
      return;
    }
    let turnRef: string;
    try {
      turnRef = decodeURIComponent(match[1]);
    } catch {
      writeJson(res, 400, rpcError(-32600, 'Invalid turn ref'));
      return;
    }
    const auth = this.registry.authenticate(turnRef, bearerOf(req.headers.authorization));
    if (!auth.ok) {
      writeJson(res, 401, rpcError(-32001, authMessage(auth.reason)));
      return;
    }
    let raw: string;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'BODY_TOO_LARGE';
      writeJson(res, tooLarge ? 413 : 400, rpcError(-32600, tooLarge ? 'Request body too large' : 'Invalid request body'));
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      writeJson(res, 400, rpcError(-32700, 'Parse error'));
      return;
    }
    const rpc = await this.dispatchRpc(body, auth.call);
    if (rpc.status === 204) {
      res.writeHead(204);
      res.end();
      return;
    }
    writeJson(res, rpc.status, rpc.body);
  }
}
