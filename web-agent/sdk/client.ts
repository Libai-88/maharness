import { readSse } from './sse';

export interface MaharnessClientOptions {
  baseUrl: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export interface SessionSnapshot {
  id: string;
  [key: string]: unknown;
}

export interface RunSnapshot {
  id: string;
  status: string;
  answer?: string;
  error?: string;
  cost?: number;
  [key: string]: unknown;
}

export interface AgentEvent {
  runId: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
}

export interface StartRunOptions {
  model?: string;
  provider?: string;
  agentMode?: 'minimal' | 'standard' | 'full';
  materials?: unknown[];
  requestKey?: string;
  frameworkChangeId?: string;
  budgetUsd?: number;
  budgetTokens?: number;
  budgetPolicy?: 'advisory' | 'enforce';
  maxTurns?: number;
  reworkOfRunId?: string;
}

export interface AnswerUserInputResult {
  messageId: string;
}

export type CardKind = 'question' | 'secret' | 'approval';

export interface CardOption {
  id: string;
  label: string;
  description?: string;
}

export interface CardSnapshot {
  id: string;
  kind: CardKind | string;
  status: string;
  title: string;
  body?: string;
  payload: {
    options?: CardOption[];
    allowFreeText?: boolean;
    secretRef?: string;
    [key: string]: unknown;
  };
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  createdAt?: number;
  expiresAt?: number;
  cardToken?: string;
  [key: string]: unknown;
}

export type CardDecision =
  | { action: 'answer'; optionId?: string; text?: string }
  | { action: 'submit'; value: string }
  | { action: 'approve' | 'reject'; reason?: string }
  | { action: 'cancel' };

export interface RespondCardOptions {
  cardToken?: string;
  idempotencyKey?: string;
}

export class MaharnessApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'MaharnessApiError';
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorOf(status: number, body: unknown): MaharnessApiError {
  const shape = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const message = typeof shape.error === 'string' ? shape.error : typeof shape.message === 'string' ? shape.message : `HTTP ${status}`;
  return new MaharnessApiError(status, typeof shape.code === 'string' ? shape.code : undefined, message, body);
}

export class MaharnessClient {
  private readonly baseUrl: string;

  constructor(private readonly options: MaharnessClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { ...(this.options.headers ?? {}), ...(extra ?? {}) };
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: this.headers({
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...((init.headers as Record<string, string> | undefined) ?? {}),
      }),
    });
    const body = await readBody(response);
    if (!response.ok) throw errorOf(response.status, body);
    return body as T;
  }

  capabilities(): Promise<Record<string, unknown>> {
    return this.request('/api/v2/capabilities');
  }

  createSession(input: {
    model: string;
    provider: string;
    workspaceId?: string;
    agentMode?: 'minimal' | 'standard' | 'full';
  }): Promise<SessionSnapshot> {
    return this.request('/api/sessions', { method: 'POST', body: JSON.stringify(input) });
  }

  startRun(sessionId: string, message: string, options: StartRunOptions = {}): Promise<{ runId: string; run: RunSnapshot }> {
    const { requestKey, ...body } = options;
    return this.request(`/api/v2/sessions/${encodeURIComponent(sessionId)}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': requestKey ?? crypto.randomUUID() },
      body: JSON.stringify({ message, ...body }),
    });
  }

  getRun(runId: string): Promise<RunSnapshot> {
    return this.request(`/api/v2/runs/${encodeURIComponent(runId)}`);
  }

  cancelRun(runId: string, resumable = false): Promise<Record<string, unknown>> {
    return this.request(`/api/v2/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ resumable }),
    });
  }

  resumeRun(runId: string): Promise<RunSnapshot> {
    return this.request(`/api/v2/runs/${encodeURIComponent(runId)}/resume`, { method: 'POST', body: '{}' });
  }

  respondApproval(approvalId: string, approved: boolean, approvalToken?: string): Promise<unknown> {
    return this.request(`/api/approvals/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      body: JSON.stringify({ approved, ...(approvalToken ? { approvalToken } : {}) }),
    });
  }

  /** 通用交互卡片列表（pending 卡片附带一次性会话凭据 cardToken）。 */
  listCards(
    query: { sessionId?: string; codingSessionId?: string; status?: string; kind?: string } = {},
  ): Promise<{ cards: CardSnapshot[] }> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value) params.set(key, value);
    }
    const qs = params.toString();
    return this.request(`/api/cards${qs ? `?${qs}` : ''}`);
  }

  /** 统一卡片响应：question/secret/approval 共用一个入口；默认附带随机幂等键。 */
  respondCard(
    cardId: string,
    decision: CardDecision,
    options: RespondCardOptions = {},
  ): Promise<{ ok: boolean; card?: CardSnapshot; duplicate?: boolean }> {
    const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    const body: Record<string, unknown> = { idempotencyKey };
    if (decision.action === 'answer') {
      body.answer = {
        ...(decision.optionId ? { optionId: decision.optionId } : {}),
        ...(decision.text !== undefined ? { text: decision.text } : {}),
      };
    } else if (decision.action === 'submit') {
      body.value = decision.value;
    } else if (decision.action === 'approve' || decision.action === 'reject') {
      body.approved = decision.action === 'approve';
      if (decision.reason) body.reason = decision.reason;
    } else {
      body.action = 'cancel';
    }
    return this.request(`/api/cards/${encodeURIComponent(cardId)}/respond`, {
      method: 'POST',
      headers: options.cardToken ? { 'x-maharness-card-token': options.cardToken } : undefined,
      body: JSON.stringify(body),
    });
  }

  /** 主动请求用户提交密钥（值只进本机加密保管库，模型只见引用）。 */
  requestSecret(input: {
    title: string;
    secretRef: string;
    description?: string;
    sessionId?: string;
    codingSessionId?: string;
  }): Promise<{ ok: boolean; card?: CardSnapshot }> {
    return this.request('/api/cards/secret-request', { method: 'POST', body: JSON.stringify(input) });
  }

  /** 向运行中的任务补充用户输入（对应服务端 POST /api/v2/runs/:id/messages）。 */
  answerUserInput(runId: string, message: string, requestKey?: string): Promise<AnswerUserInputResult> {
    return this.request<AnswerUserInputResult>(`/api/v2/runs/${encodeURIComponent(runId)}/messages`, {
      method: 'POST',
      headers: { 'Idempotency-Key': requestKey ?? crypto.randomUUID() },
      body: JSON.stringify({ message }),
    });
  }

  async *events(runId: string, afterCursor = 0, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.baseUrl}/api/v2/runs/${encodeURIComponent(runId)}/events`, {
      headers: this.headers({ Accept: 'text/event-stream', 'Last-Event-ID': String(afterCursor) }),
      signal,
    });
    if (!response.ok) throw errorOf(response.status, await readBody(response));
    if (!response.body) return;
    for await (const frame of readSse(response.body, signal)) {
      const seq = Number(frame.id);
      if (!Number.isSafeInteger(seq)) continue;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(frame.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      yield { runId, seq, type: frame.event ?? 'message', data };
    }
  }
}
