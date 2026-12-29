import type { Express, Response } from 'express';
import { writeSseEvent } from '../http/sse-visibility';
import { randomUUID } from 'node:crypto';
import { approvalTokens } from './approvals';
import { getChatRuntime, SseConnectionLimiter, tenantIdOf, type RouteDeps } from './shared';
import { auditSseLifecycle } from '../security-policy';
import { createSseFanoutHub } from './events-fanout';

export { sseEventVisible } from '../http/sse-visibility';

/** 新连接回放待答卡片（含 cardToken）；实时事件由共享扇出 hub 广播。 */
function replayPendingCards(res: Response, deps: RouteDeps, tenantId: string): void {
  for (const card of deps.cards?.list(tenantId, { statuses: ['pending'], limit: 100 }) ?? []) {
    writeSseEvent(res, 'card.requested', {
      cardId: card.id,
      id: card.id,
      kind: card.kind,
      status: card.status,
      title: card.title,
      ...(card.body ? { body: card.body } : {}),
      payload: card.payload,
      tenantId,
      ...(card.sessionId ? { sessionId: card.sessionId } : {}),
      ...(card.codingSessionId ? { codingSessionId: card.codingSessionId } : {}),
      createdAt: card.createdAt,
      expiresAt: card.expiresAt,
      ...(card.cardToken ? { cardToken: card.cardToken } : {}),
    });
  }
}

function replayApprovals(res: Response, deps: RouteDeps, tenantId: string): void {
  const { kernel } = deps;
  for (const a of getChatRuntime(kernel)?.listApprovals() ?? []) {
    if (!a.sessionId || !deps.store.getSession(a.sessionId, tenantId)) continue;
    writeSseEvent(res, 'approval.requested', {
      approvalId: a.id,
      name: a.name,
      summary: a.summary,
      sessionId: a.sessionId,
      runId: a.runId,
      parentRunId: a.parentRunId,
      approvalSource: a.approvalSource,
      createdAt: a.createdAt,
      expiresAt: a.expiresAt,
      approvalToken: approvalTokens.issue(a.id, a.sessionId, a.expiresAt),
    });
  }
}

export function registerEventRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, tracker } = deps;
  const connectionLimiter = deps.sseLimiter ?? new SseConnectionLimiter(Math.max(1, kernel.config.get<number>('sse.maxConnections', 8)));
  const hub = createSseFanoutHub(kernel, deps);

  app.get('/api/events', (req, res) => {
    const tenantId = tenantIdOf(req);
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      hub.remove(res);
      connectionLimiter.release(res);
      tracker?.onDisconnect(res);
      auditSseLifecycle(kernel, deps.store, 'disconnected', connectionId);
    };
    if (
      !connectionLimiter.tryAcquire(res, () => {
        cleanup();
        res.end();
      })
    ) {
      res.setHeader('Retry-After', '15');
      return res.status(429).json({ error: '实时事件连接数已达上限，请稍后重试' });
    }
    const connectionId = randomUUID();
    res.setHeader('X-Connection-ID', connectionId);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-SSE-Retry': '15000',
    });
    res.write('retry: 15000\n\n');
    tracker?.onConnect(res);
    res.write(`: connection ${connectionId}\n\n`);
    try {
      replayApprovals(res, deps, tenantId);
      replayPendingCards(res, deps, tenantId);
    } catch {
      /* 服务未就绪时静默：事件流本身仍可用 */
    }
    res.once('close', cleanup);
    hub.add(res, tenantId);
    auditSseLifecycle(kernel, deps.store, 'connected', connectionId);
  });
}
