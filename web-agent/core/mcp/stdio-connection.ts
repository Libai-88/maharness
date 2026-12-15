/**
 * MCP stdio 传输：JSON-RPC 2.0 over 子进程 stdio。
 *
 * 只依赖协议类型、安全/启动辅助与工具适配层；不依赖插件入口，便于独立测试。
 */
import { spawn } from 'node:child_process';
import { currentModelScope, withModelScope, type ModelCallScope } from './sdk';
import type {
  McpCallResult,
  McpConnection,
  McpPromptDef,
  McpResourceContent,
  McpResourceDef,
  McpToolDef,
  PendingEntry,
  ServerCfg,
} from './protocol';
import { MCP_PROTOCOL_VERSION } from './protocol';
import { buildSpawnEnv } from './security';
import { buildSpawnPlan, taskkillArgs } from './spawn';
import { listAllPages } from './tool-adapter';

export class StdioConnection implements McpConnection {
  private readonly samplingScopes = new Map<symbol, ModelCallScope | undefined>();
  private proc: ReturnType<typeof spawn> | null = null;
  private pending = new Map<number, PendingEntry>();
  private nextId = 1;
  private buf = '';
  private closed = false;
  initialized = false;
  onListChanged?: () => void;
  samplingHandler?: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  rootsProvider?: () => { uri: string; name?: string }[];

  constructor(
    private name: string,
    private cfg: ServerCfg,
  ) {}

  private write(obj: unknown): void {
    if (this.proc?.stdin?.writable) this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  async initialize(): Promise<void> {
    // 允许同一实例重连：旧进程/缓冲/请求表必须整体丢弃，不能沿用半个会话。
    if (this.proc) {
      this.close();
    }
    this.closed = false;
    this.initialized = false;
    this.pending.clear();
    this.nextId = 1;
    this.buf = '';
    const cmd = this.cfg.command;
    if (!cmd) throw new Error('stdio server 缺少 command');
    const env = buildSpawnEnv(this.cfg);
    if (this.cfg.inheritEnv) {
      console.warn(`[mcp:${this.name}] inheritEnv=true：父进程全部环境变量透传给该 server（凭据外泄风险，请确认 server 可信）`);
    }
    const plan = buildSpawnPlan(cmd, this.cfg.args ?? []);
    this.proc = spawn(plan.file, plan.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true,
      shell: plan.shell,
    });
    this.proc.stdout?.on('data', (chunk: Buffer) => this.onData(chunk));
    this.proc.stderr?.on('data', (chunk: Buffer) => {
      const s = String(chunk).trim();
      if (s) console.warn(`[mcp:${this.name}] stderr: ${s.slice(0, 300)}`);
    });
    this.proc.on('error', (err) =>
      this.failAll(
        new Error(
          `进程启动失败: ${err.message}` +
            (plan.shell ? `（已经 cmd.exe 解析，命令行：${String(plan.file).slice(0, 160)}）` : '') +
            ((err as NodeJS.ErrnoException).code === 'ENOENT' ? '——请确认命令已安装且在 PATH 上' : ''),
        ),
      ),
    );
    this.proc.on('exit', (code) => this.failAll(new Error(`进程退出 code=${code}`)));
    const v = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        roots: { listChanged: false },
        ...(this.samplingHandler ? { sampling: {} } : {}),
      },
      clientInfo: { name: 'maharness', version: '0.1.0' },
    });
    const agreed = (v as { protocolVersion?: string } | undefined)?.protocolVersion;
    this.notify('notifications/initialized', {});
    this.initialized = true;
    console.log(`[mcp:${this.name}] 已连接（协议 ${agreed ?? '未知'}）`);
  }

  private onData(chunk: Buffer): void {
    this.buf += chunk.toString('utf8');
    let idx = this.buf.indexOf('\n');
    while (idx >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (line) this.handleLine(line);
      idx = this.buf.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    try {
      const msg = JSON.parse(line) as {
        id?: number | string;
        method?: string;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (p.timer) clearTimeout(p.timer);
        if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
        if (msg.error) p.reject(new Error(msg.error.message ?? 'JSON-RPC 错误'));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method && msg.id !== undefined) {
        void this.handleServerRequest(msg.id, msg.method, (msg as { params?: Record<string, unknown> }).params);
        return;
      }
      if (msg.method?.startsWith('notifications/')) {
        if (msg.method.endsWith('/list_changed')) this.onListChanged?.();
        if (process.env.DEBUG) console.debug(`[mcp:${this.name}] 通知 ${msg.method}`);
      }
    } catch {
      /* 非 JSON 行忽略 */
    }
  }

  /** MCP server 反向请求：只声明支持的能力给出结果，其余显式返回 -32601，避免 server 端悬挂。 */
  private async handleServerRequest(id: number | string, method: string, params?: Record<string, unknown>): Promise<void> {
    if (method === 'ping') {
      this.write({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'roots/list') {
      this.write({ jsonrpc: '2.0', id, result: { roots: this.rootsProvider?.() ?? [] } });
      return;
    }
    if (method === 'sampling/createMessage' && this.samplingHandler) {
      try {
        const scopes = [...this.samplingScopes.values()];
        const scope = scopes.length === 1 ? scopes[0] : undefined;
        if (!scope) throw new Error('MCP sampling task ownership is missing or ambiguous');
        const handler = this.samplingHandler;
        if (!handler) throw new Error('MCP sampling handler is missing');
        const result = await withModelScope(scope, () => handler(params ?? {}));
        this.write({ jsonrpc: '2.0', id, result });
      } catch (error) {
        this.write({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        });
      }
      return;
    }
    const supported = method === 'sampling/createMessage' || method === 'elicitation/create' || method === 'completion/complete';
    this.write({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: supported ? `maharness 未启用 ${method}（客户端能力未声明）` : `不支持的方法: ${method}`,
      },
    });
  }

  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('MCP 请求已取消'));
        return;
      }
      const id = this.nextId++;
      const entry: PendingEntry = { resolve, reject, signal };
      this.pending.set(id, entry);
      const cleanup = () => {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      };
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          cleanup();
          reject(new Error(`MCP 请求超时: ${method}`));
        }
      }, 30_000);
      timer.unref?.();
      entry.timer = timer;
      entry.onAbort = () => {
        if (!this.pending.delete(id)) return;
        cleanup();
        this.write({ jsonrpc: '2.0', method: '$/cancelRequest', params: { requestId: id } });
        reject(new Error('MCP 请求已取消'));
      };
      signal?.addEventListener('abort', entry.onAbort, { once: true });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
      p.reject(err);
    }
    this.pending.clear();
  }

  async toolsList(): Promise<McpToolDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: McpToolDef[];
        nextCursor?: string;
      };
      return { items: r.tools ?? [], nextCursor: r.nextCursor };
    });
  }

  async toolsCall(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    const key = Symbol();
    this.samplingScopes.set(key, currentModelScope());
    try {
      const r = (await this.request('tools/call', { name, arguments: args }, signal)) as McpCallResult;
      return r ?? {};
    } finally {
      this.samplingScopes.delete(key);
    }
  }

  async resourcesList(): Promise<McpResourceDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.request('resources/list', cursor ? { cursor } : {})) as {
        resources?: McpResourceDef[];
        nextCursor?: string;
      };
      return { items: r.resources ?? [], nextCursor: r.nextCursor };
    });
  }

  async resourcesRead(uri: string): Promise<McpResourceContent[]> {
    const r = (await this.request('resources/read', { uri })) as { contents?: McpResourceContent[] };
    return r.contents ?? [];
  }

  async promptsList(): Promise<McpPromptDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.request('prompts/list', cursor ? { cursor } : {})) as {
        prompts?: McpPromptDef[];
        nextCursor?: string;
      };
      return { items: r.prompts ?? [], nextCursor: r.nextCursor };
    });
  }

  async promptsGet(
    name: string,
    args: Record<string, string>,
  ): Promise<{ description?: string; messages?: { role?: string; content?: { type?: string; text?: string } }[] }> {
    return (await this.request('prompts/get', { name, arguments: args })) as {
      description?: string;
      messages?: { role?: string; content?: { type?: string; text?: string } }[];
    };
  }

  close(): void {
    this.closed = true;
    this.initialized = false;
    this.failAll(new Error('连接已关闭'));
    // Windows 下 `npx`→`node` 是孙进程，proc.kill() 只杀直接子进程，孙进程滞留；
    // 与 core/powershell/index.ts 的超时回收一致，用 taskkill /T /F 杀整棵进程树。
    const args = taskkillArgs(process.platform, this.proc?.pid);
    if (args) {
      try {
        spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' });
      } catch {
        /* 忽略 */
      }
    }
    try {
      this.proc?.kill();
    } catch {
      /* 忽略 */
    }
    this.proc = null;
  }
}
