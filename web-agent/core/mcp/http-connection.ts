/**
 * MCP stateless HTTP 传输（2026-07-28 规范形态）。
 *
 * 只依赖协议类型、安全辅助与工具适配层；不依赖插件入口，便于独立测试。
 */
import type { McpCallResult, McpConnection, McpPromptDef, McpResourceContent, McpResourceDef, McpToolDef, ServerCfg } from './protocol';
import { MCP_PROTOCOL_VERSION } from './protocol';
import type { McpOAuthClient } from './oauth';
import { assertSafeMcpUrl, buildHttpHeaders, resolveSafeMcpTarget } from './security';
import { listAllPages } from './tool-adapter';

export class HttpConnection implements McpConnection {
  private nextId = 10;
  private accessToken?: string;
  private refreshing?: Promise<void>;
  initialized = false;
  onListChanged?: () => void;

  constructor(
    private name: string,
    private cfg: ServerCfg,
    private oauth?: McpOAuthClient,
  ) {}

  /**
   * 端点校验（每次调用都过一遍，结果按 url 记忆，避免重复 DNS）：
   * 与 search（core/search/index.ts assertPublicUrl）、providers（server/routes/shared.ts
   * assertPublicHttpUrl）同款防护——不校验则本传输是直连内网的旁路（SSRF）。
   */
  private async safeUrl(): Promise<string> {
    const raw = this.cfg.url;
    if (!raw) throw new Error('http server 缺少 url');
    // 每次请求都重新校验；真正的地址钉死在 pinnedFetch 的 socket lookup 上。
    await assertSafeMcpUrl(raw, { allowPrivate: this.cfg.allowPrivate });
    return raw;
  }

  /** 用一次 DNS 结果建立本次连接：校验过的 IP 直接交给 socket lookup，避免二次解析。 */
  private async pinnedFetch(url: string, init: RequestInit): Promise<Response> {
    const { Agent, fetch: undiciFetch } = await import('undici');
    const target = await resolveSafeMcpTarget(url, { allowPrivate: this.cfg.allowPrivate });
    const address = target.addresses[0];
    if (!address) throw new Error(`MCP url 域名无法解析: ${url}`);
    const dispatcher = new Agent({
      connect: {
        lookup: (hostname, options, callback) => {
          if (hostname !== target.url.hostname.replace(/^\[|\]$/g, '')) {
            callback(new Error('连接主机与已校验主机不一致'), '', 0);
            return;
          }
          if (options.all) callback(null, [address]);
          else callback(null, address.address, address.family);
        },
      },
    });
    try {
      return (await undiciFetch(target.url, { ...init, dispatcher } as never)) as unknown as Response;
    } finally {
      await dispatcher.close().catch(() => undefined);
    }
  }

  private async refreshAccessToken(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const cfg = this.cfg.auth?.type === 'bearer' ? this.cfg.auth.refresh : undefined;
      if (!cfg) throw new Error('未配置 refresh token 流程');
      const refreshToken = process.env[cfg.refreshTokenEnv];
      if (!refreshToken) throw new Error(`MCP refresh token 未配置: ${cfg.refreshTokenEnv}`);
      await assertSafeMcpUrl(cfg.tokenUrl, { allowPrivate: this.cfg.allowPrivate });
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        ...(cfg.clientIdEnv && process.env[cfg.clientIdEnv] ? { client_id: String(process.env[cfg.clientIdEnv]) } : {}),
        ...(cfg.clientSecretEnv && process.env[cfg.clientSecretEnv] ? { client_secret: String(process.env[cfg.clientSecretEnv]) } : {}),
      });
      const res = await this.pinnedFetch(cfg.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`MCP token refresh HTTP ${res.status}`);
      const data = (await res.json()) as { access_token?: string };
      if (!data.access_token) throw new Error('MCP token refresh 未返回 access_token');
      this.accessToken = data.access_token;
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.postOnce(body, signal);
    } catch (err) {
      if (this.oauth && err instanceof Error && /HTTP 401/.test(err.message)) {
        await this.oauth.refreshNow();
        return this.postOnce(body, signal);
      }
      if (this.cfg.auth?.type === 'bearer' && this.cfg.auth.refresh && err instanceof Error && /HTTP 401/.test(err.message)) {
        await this.refreshAccessToken();
        return this.postOnce(body, signal);
      }
      throw err;
    }
  }

  private async postOnce(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const url = await this.safeUrl();
    const headers = buildHttpHeaders(this.cfg, process.env, this.accessToken);
    const oauthToken = this.oauth ? await this.oauth.getAccessToken() : undefined;
    const res = await this.pinnedFetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        ...(oauthToken ? { Authorization: `Bearer ${oauthToken}` } : {}),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Method': String(body.method ?? ''),
        'Mcp-Protocol-Version': MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify(body),
      // stateless 无会话可续，重定向一律不跟随：跟随机重定向会绕开上面的端点校验
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    // stateless 响应 = JSON（兼容部分 server 返回 SSE 帧，取 data: 行）
    try {
      return JSON.parse(text);
    } catch {
      const line = text.split('\n').find((l) => l.startsWith('data:'));
      if (line) return JSON.parse(line.slice(5).trim());
      throw new Error('MCP HTTP 响应不是有效 JSON');
    }
  }

  async initialize(): Promise<void> {
    this.accessToken = undefined;
    // stateless：先 server/discover 探测能力（新规范）；失败则回退 legacy initialize
    try {
      await this.post({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} });
    } catch {
      await this.post({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { roots: { listChanged: false } },
          clientInfo: { name: 'maharness', version: '0.1.0' },
        },
      });
    }
    this.initialized = true;
    console.log(`[mcp:${this.name}] 已连接（http）`);
  }

  async toolsList(): Promise<McpToolDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/list', params: cursor ? { cursor } : {} })) as {
        result?: { tools?: McpToolDef[]; nextCursor?: string };
      };
      return { items: r.result?.tools ?? [], nextCursor: r.result?.nextCursor };
    });
  }

  async toolsCall(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name, arguments: args } }, signal)) as {
      result?: { content?: { type?: string; text?: string }[]; isError?: boolean };
      error?: { message?: string };
    };
    if (r.error) throw new Error(r.error.message ?? 'MCP 调用错误');
    return r.result ?? {};
  }

  async resourcesList(): Promise<McpResourceDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'resources/list', params: cursor ? { cursor } : {} })) as {
        result?: { resources?: McpResourceDef[]; nextCursor?: string };
      };
      return { items: r.result?.resources ?? [], nextCursor: r.result?.nextCursor };
    });
  }

  async resourcesRead(uri: string): Promise<McpResourceContent[]> {
    const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'resources/read', params: { uri } })) as {
      result?: { contents?: McpResourceContent[] };
    };
    return r.result?.contents ?? [];
  }

  async promptsList(): Promise<McpPromptDef[]> {
    return listAllPages(async (cursor) => {
      const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'prompts/list', params: cursor ? { cursor } : {} })) as {
        result?: { prompts?: McpPromptDef[]; nextCursor?: string };
      };
      return { items: r.result?.prompts ?? [], nextCursor: r.result?.nextCursor };
    });
  }

  async promptsGet(
    name: string,
    args: Record<string, string>,
  ): Promise<{ description?: string; messages?: { role?: string; content?: { type?: string; text?: string } }[] }> {
    const r = (await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'prompts/get', params: { name, arguments: args } })) as {
      result?: { description?: string; messages?: { role?: string; content?: { type?: string; text?: string } }[] };
      error?: { message?: string };
    };
    if (r.error) throw new Error(r.error.message ?? 'MCP prompt 读取错误');
    return r.result ?? {};
  }

  close(): void {
    /* http 无长连接 */
  }
}
