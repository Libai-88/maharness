/**
 * server/acp/agent-server.ts —— 把 maharness 作为标准 ACP Agent 暴露给 IDE（Zed / JetBrains 等）的协议状态机
 *
 * 桥接本地已运行（或由 CLI 自动拉起）的 maharness HTTP 宿主，复用其鉴权、工具、权限审批板与沙箱；
 * 不自行初始化内核或监听端口，stdout 仅承载 JSON-RPC。
 */
import { basename } from 'node:path';
import { MaharnessClient } from '../../sdk/client';
import type { JsonRpcLinePeer } from './stdio-jsonrpc';
import { buildPermissionRequest, mapRunStatusToStopReason, permissionResultToApproved, toSessionUpdates } from './updates';

interface SessionState {
  id: string;
  cwd: string;
  workspaceId?: string;
  model: string;
  provider: string;
  abort?: AbortController;
  runId?: string;
  cancelled: boolean;
}

interface ProviderLike {
  id: string;
  defaultModel?: string;
  models?: Array<{ modelId: string; enabled?: boolean }>;
  enabled?: boolean;
}

export interface AcpAgentServerOptions {
  peer: JsonRpcLinePeer;
  baseUrl: string;
  token?: string;
  requireToken?: boolean;
  client?: MaharnessClient;
  fetchImpl?: typeof fetch;
}

export class AcpAgentServer {
  private readonly client: MaharnessClient;
  private readonly fetchImpl: typeof fetch;
  private readonly sessions = new Map<string, SessionState>();
  private authenticated = false;

  constructor(private readonly opts: AcpAgentServerOptions) {
    const headers: Record<string, string> = {};
    if (opts.token) headers['x-maharness-token'] = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.client = opts.client ?? new MaharnessClient({ baseUrl: opts.baseUrl.replace(/\/+$/, ''), headers, fetchImpl: this.fetchImpl });
  }

  async handleRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.handleInitialize(params);
      case 'authenticate':
        return this.handleAuthenticate(params);
      case 'session/new':
        this.ensureAuthenticatedIfRequired();
        return this.handleNewSession(params);
      case 'session/load':
        this.ensureAuthenticatedIfRequired();
        return this.handleLoadSession(params);
      case 'session/prompt':
        this.ensureAuthenticatedIfRequired();
        return this.handlePrompt(params);
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  handleNotification(method: string, params: Record<string, unknown>): void {
    if (method === 'session/cancel') {
      void this.handleCancel(String(params.sessionId || ''));
    }
  }

  private handleInitialize(_params: Record<string, unknown>): Record<string, unknown> {
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
      },
      authMethods: [
        {
          id: 'maharness-api-token',
          name: 'MAHARNESS_API_TOKEN',
          description: '本机 maharness API Token 鉴权（与 headless HTTP 鉴权一致）',
        },
      ],
      agentInfo: { name: 'maharness', version: '0.18.0' },
    };
  }

  private ensureAuthenticatedIfRequired(): void {
    if (this.opts.requireToken && !this.authenticated) {
      throw Object.assign(new Error('Authentication required: 请先调用 authenticate(methodId="maharness-api-token")'), { code: -32000 });
    }
  }

  private async handleAuthenticate(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const methodId = String(params.methodId || '');
    if (methodId !== 'maharness-api-token' && methodId !== 'local') {
      throw Object.assign(new Error(`未知鉴权方式: ${methodId}`), { code: -32000 });
    }
    if (this.opts.token) {
      const supplied = (params.token ?? (params._meta as Record<string, unknown> | undefined)?.token) as string | undefined;
      if (supplied !== this.opts.token) {
        throw Object.assign(new Error('Token 缺失或不匹配，拒绝访问'), { code: -32000 });
      }
    }
    await this.client.capabilities();
    this.authenticated = true;
    return {};
  }

  private async apiFetch(path: string, init?: RequestInit): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.opts.token) headers['x-maharness-token'] = this.opts.token;
    return this.fetchImpl(`${this.opts.baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    });
  }

  private async resolveWorkspaceId(cwd: string): Promise<string | undefined> {
    if (!cwd) return undefined;
    try {
      const listRes = await this.apiFetch('/api/workspaces');
      if (listRes.ok) {
        const body = (await listRes.json()) as { workspaces?: Array<{ id: string; path: string }> } | Array<{ id: string; path: string }>;
        const arr = Array.isArray(body) ? body : (body.workspaces ?? []);
        const found = arr.find((w) => w.path.toLowerCase() === cwd.toLowerCase());
        if (found) return found.id;
      }
      const createRes = await this.apiFetch('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({ path: cwd, name: basename(cwd) }),
      });
      if (createRes.ok) {
        const created = (await createRes.json()) as { id?: string; workspace?: { id?: string } };
        return created.id ?? created.workspace?.id;
      }
    } catch (err) {
      process.stderr.write(`[acp] workspace 映射回退默认沙箱: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    return undefined;
  }

  private async resolveDefaultModel(): Promise<{ model: string; provider: string }> {
    const envProvider = process.env.MAHARNESS_PROVIDER || '';
    const envModel = process.env.MAHARNESS_MODEL || '';
    if (envProvider && envModel) return { model: envModel, provider: envProvider };
    try {
      const res = await this.apiFetch('/api/providers');
      if (res.ok) {
        const body = (await res.json()) as { providers?: ProviderLike[] } | ProviderLike[];
        const list = (Array.isArray(body) ? body : (body.providers ?? [])).filter((p) => p.enabled !== false);
        const first = list[0];
        const model = first?.defaultModel || first?.models?.find((m) => m.enabled !== false)?.modelId || '';
        if (first && model) return { model, provider: first.id };
      }
    } catch {
      /* 回退空模型交由宿主建会话默认逻辑处理 */
    }
    return { model: envModel, provider: envProvider };
  }

  private async handleNewSession(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const cwd = String(params.cwd || '');
    const meta = (params._meta as Record<string, unknown> | undefined) ?? {};
    const def = await this.resolveDefaultModel();
    const workspaceId = await this.resolveWorkspaceId(cwd);
    const session = await this.client.createSession({
      model: String(meta.model || def.model || ''),
      provider: String(meta.provider || def.provider || ''),
      ...(workspaceId ? { workspaceId } : {}),
    });
    const state: SessionState = {
      id: session.id,
      cwd,
      ...(workspaceId ? { workspaceId } : {}),
      model: String(meta.model || def.model || ''),
      provider: String(meta.provider || def.provider || ''),
      cancelled: false,
    };
    this.sessions.set(session.id, state);
    return {
      sessionId: session.id,
      modes: {
        currentModeId: 'default',
        availableModes: [{ id: 'default', name: 'Default', description: '按宿主权限策略执行，需审批工具通过 IDE 弹窗确认' }],
      },
    };
  }

  private async handleLoadSession(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = String(params.sessionId || '');
    const cwd = String(params.cwd || '');
    const workspaceId = await this.resolveWorkspaceId(cwd);
    this.sessions.set(sessionId, {
      id: sessionId,
      cwd,
      ...(workspaceId ? { workspaceId } : {}),
      model: '',
      provider: '',
      cancelled: false,
    });
    const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`);
    if (res.ok) {
      const body = (await res.json()) as Array<{ role: string; content: string }> | { messages?: Array<{ role: string; content: string }> };
      const list = Array.isArray(body) ? body : (body.messages ?? []);
      for (const m of list) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        const kind = m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
        this.opts.peer.notify('session/update', {
          sessionId,
          update: { sessionUpdate: kind, content: { type: 'text', text: m.content || '' } },
        });
      }
    }
    return {};
  }

  private extractPromptText(blocks: unknown): string {
    if (!Array.isArray(blocks)) return '';
    const parts: string[] = [];
    for (const raw of blocks) {
      if (!raw || typeof raw !== 'object') continue;
      const b = raw as { type?: string; text?: string; uri?: string; resource?: { text?: unknown; uri?: string } };
      if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (b.type === 'resource' && b.resource) parts.push(`\n[嵌入资源 ${b.resource.uri || ''}]\n${String(b.resource.text ?? '')}\n`);
      else if (b.type === 'resource_link' && b.uri) parts.push(`\n[资源引用] ${b.uri}\n`);
    }
    return parts.join('\n');
  }

  private handleCancel(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.cancelled = true;
    s.abort?.abort();
    if (s.runId) void this.client.cancelRun(s.runId, false).catch(() => undefined);
  }

  private async requestApprovalViaIde(sessionId: string, evData: Record<string, unknown>): Promise<boolean> {
    const info = {
      id: String(evData.approvalId || ''),
      ...(typeof evData.name === 'string' ? { name: evData.name } : {}),
      ...(typeof evData.summary === 'string' ? { summary: evData.summary } : {}),
    };
    try {
      const res = await this.opts.peer.request('session/request_permission', buildPermissionRequest(sessionId, info));
      return permissionResultToApproved(res);
    } catch {
      return false;
    }
  }

  private async runPromptSession(s: SessionState, text: string): Promise<string> {
    const ac = new AbortController();
    s.abort = ac;
    s.cancelled = false;
    const started = await this.client.startRun(s.id, text, {
      ...(s.model ? { model: s.model } : {}),
      ...(s.provider ? { provider: s.provider } : {}),
      requestKey: `acp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
    s.runId = started.runId;
    const token = (evData: Record<string, unknown>) => (typeof evData.approvalToken === 'string' ? evData.approvalToken : undefined);
    for await (const ev of this.client.events(started.runId, 0, ac.signal)) {
      if (process.env.MAHARNESS_ACP_DEBUG === '1') {
        process.stderr.write(`[acp] event=${ev.type} ${JSON.stringify(ev.data).slice(0, 200)}\n`);
      }
      if (ev.type === 'approval_required' && ev.data.active !== false) {
        const approved = s.cancelled ? false : await this.requestApprovalViaIde(s.id, ev.data);
        await this.client.respondApproval(String(ev.data.approvalId || ''), approved, token(ev.data)).catch(() => undefined);
        continue;
      }
      for (const u of toSessionUpdates(s.id, ev.type, ev.data)) this.opts.peer.notify('session/update', u);
    }
    const run = await this.client.getRun(started.runId).catch(() => ({ id: started.runId, status: 'succeeded' }));
    return mapRunStatusToStopReason(run.status, ac.signal.aborted || s.cancelled);
  }

  private async handlePrompt(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = String(params.sessionId || '');
    let s = this.sessions.get(sessionId);
    if (!s) {
      const workspaceId = await this.resolveWorkspaceId(String(params.cwd || ''));
      s = {
        id: sessionId,
        cwd: String(params.cwd || ''),
        ...(workspaceId ? { workspaceId } : {}),
        model: '',
        provider: '',
        cancelled: false,
      };
      this.sessions.set(sessionId, s);
    }
    const text = this.extractPromptText(params.prompt);
    try {
      const stopReason = await this.runPromptSession(s, text);
      return { stopReason };
    } catch (err) {
      if (s.cancelled || (err instanceof Error && err.name === 'AbortError')) return { stopReason: 'cancelled' };
      const message = `宿主执行异常：${err instanceof Error ? err.message : String(err)}`;
      this.opts.peer.notify('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } },
      });
      return { stopReason: 'end_turn' };
    }
  }
}
