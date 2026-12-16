/** 现场验收用的最小 HTTP 客户端：只依赖真实 server 与真实模型，不 mock。 */
import { createServer } from 'node:http';

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

export type Run = {
  id: string;
  sessionId: string;
  status: string;
  answer?: string;
  error?: string;
  problem?: { code?: string };
  toolNames?: string[];
  authorization?: { approval?: string };
  fullAccessAudit?: { noticeVersion?: string };
};

export function acceptanceClient(base: string, model: string, provider: string) {
  async function json<T = unknown>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${path} ${response.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
  async function expectFailure(path: string, init: RequestInit, status: number, code: string): Promise<void> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    });
    const text = await response.text();
    if (response.status !== status || !text.includes(code))
      throw new Error(`${path} expected ${status}/${code}, got ${response.status}: ${text.slice(0, 240)}`);
  }

  async function waitRun(id: string, sessionId?: string, timeoutMs = 180_000): Promise<Run> {
    const deadline = Date.now() + timeoutMs;
    let approvals = 0;
    let run = await json<Run>(`/api/v2/runs/${id}`);
    while (!['completed', 'failed', 'cancelled'].includes(run.status) && Date.now() < deadline) {
      if (sessionId && run.status === 'waiting_approval' && approvals < 5) {
        const pending = (await json<{ pending: { id: string }[] }>(`/api/approvals?sessionId=${sessionId}`)).pending;
        if (pending.length) {
          await json(`/api/approvals/${pending[0].id}`, { method: 'POST', body: JSON.stringify({ approved: true }) });
          approvals++;
          console.log(`APPROVE ${pending[0].id}`);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
      run = await json<Run>(`/api/v2/runs/${id}`);
    }
    return run;
  }

  async function assistantText(sessionId: string): Promise<string> {
    const messages = await json<{ role: string; content?: string }[]>(`/api/sessions/${sessionId}/messages`);
    return [...messages].reverse().find((message) => message.role === 'assistant' && message.content?.trim())?.content ?? '';
  }

  async function chat(prompt: string, options: Record<string, unknown> = {}) {
    const session = await json<{ id: string }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ model, provider }),
    });
    const created = await json<{ runId: string }>(`/api/v2/sessions/${session.id}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ message: prompt, model, provider, ...options }),
    });
    const run = await waitRun(created.runId, session.id);
    return { sessionId: session.id, run, answer: await assistantText(session.id) };
  }

  return { json, expectFailure, waitRun, assistantText, chat };
}
