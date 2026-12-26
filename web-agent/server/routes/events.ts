/**
 * server/routes/events.ts —— 全局事件流（前端实时面板，SSE）
 */
import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import { APPROVAL_TIMEOUT } from '../host/adapters/chat';
import { approvalTokens } from './approvals';
import { getChatRuntime, SseConnectionLimiter, tenantIdOf, type RouteDeps } from './shared';
import { auditSseLifecycle } from '../security-policy';

// ---- M2 /api/events 事件类型白名单 ----
// 只转发前端实际消费的事件（ui/src/App.tsx 确认：trace.step / plan.updated /
// todo.updated / workbench.updated / approval.requested / provider.*），宁少勿多——
// 其余总线事件（plugin.* / config.changed / kernel.* 等）属于内部观测噪声，不进 SSE；
// 前端将来需要新事件时在此显式登记。
// parallel.progress：并行小队的分头进度——不让它进白名单，用户就只能干等一条
// 4 分钟超时后的结果（"小队在干嘛"完全没有回声）。
const SSE_EVENT_TYPES = new Set([
  'trace.step',
  'plan.updated',
  'todo.updated',
  'workbench.updated',
  'items.updated',
  'approval.requested',
  'provider.error',
  'provider.ok',
  'parallel.progress',
  'experience.review.updated',
  'experience.finding.updated',
  'card.requested',
  'card.resolved',
  'card.updated',
  'coding.updated',
]);
/** SSE 单连接待发缓冲上限：write 返回 false（内核缓冲满）且超过该值 → 销毁连接（慢客户端背压保护） */
const SSE_BACKPRESSURE_BYTES = 1_048_576;
const DEFAULT_TENANT_ONLY_TYPES = new Set([
  'trace.step',
  'plan.updated',
  'todo.updated',
  'workbench.updated',
  'items.updated',
  'approval.requested',
  'coding.updated',
]);

function isDefaultTenantEvent(type: string): boolean {
  return DEFAULT_TENANT_ONLY_TYPES.has(type) || type.startsWith('card.');
}

/** 向一条 SSE 连接写一帧事件；序列化失败或连接已关闭时静默跳过。 */
function writeSseEvent(res: Response, type: string, data: unknown, traceId?: string): void {
  let frame: string;
  try {
    frame = `event: event\ndata: ${JSON.stringify({ type, traceId, data, ts: Date.now() })}\n\n`;
  } catch {
    return;
  }
  try {
    // M2 背压：缓冲满则销毁连接，慢客户端会自动重连
    if (!res.write(frame) && res.writableLength > SSE_BACKPRESSURE_BYTES) res.destroy();
  } catch {
    /* 已关闭 */
  }
}

/** SSE 事件的租户可见性；sessionTenant 返回该会话所属租户（不存在返回 undefined）。 */
export function sseEventVisible(
  type: string,
  data: unknown,
  tenantId: string,
  sessionTenant: (sessionId: string) => string | undefined,
): boolean {
  const d = (data ?? {}) as { tenantId?: unknown; sessionId?: unknown };
  const eventTenant = typeof d.tenantId === 'string' ? d.tenantId : undefined;
  if (eventTenant) return eventTenant === tenantId;
  const sessionId = typeof d.sessionId === 'string' ? d.sessionId : undefined;
  if (sessionId) return sessionTenant(sessionId) === tenantId;
  if (isDefaultTenantEvent(type)) {
    return tenantId === 'default';
  }
  return true;
}

interface ForwardableEvent {
  type: string;
  data?: unknown;
  traceId?: string;
}

function forwardCardRequested(res: Response, deps: RouteDeps, e: ForwardableEvent): boolean {
  const d = (e.data ?? {}) as { cardId?: string };
  const token = d.cardId && deps.cards ? deps.cards.issueToken(d.cardId) : undefined;
  writeSseEvent(res, e.type, { ...(e.data as object), ...(token ? { cardToken: token } : {}) }, e.traceId);
  return true;
}

function forwardApprovalRequested(res: Response, kernel: RouteDeps['kernel'], e: ForwardableEvent): boolean {
  const d = (e.data ?? {}) as { approvalId?: string; sessionId?: string; runId?: string; parentRunId?: string; createdAt?: number };
  if (!d.approvalId) return false;
  const live = getChatRuntime(kernel)
    ?.listApprovals()
    .find((a) => a.id === d.approvalId);
  const sessionId = d.sessionId ?? live?.sessionId;
  const expiresAt = live?.expiresAt ?? Date.now() + APPROVAL_TIMEOUT;
  writeSseEvent(
    res,
    e.type,
    {
      ...d,
      sessionId,
      runId: d.runId ?? live?.runId,
      parentRunId: d.parentRunId ?? live?.parentRunId,
      approvalSource: live?.approvalSource,
      createdAt: d.createdAt ?? live?.createdAt,
      expiresAt,
      approvalToken: approvalTokens.issue(d.approvalId, sessionId, expiresAt),
    },
    e.traceId,
  );
  return true;
}

/** 转发需要临时凭据的总线事件：approval.requested 铸审批凭据、card.requested 铸卡片凭据。 */
function forwardTokenEvent(res: Response, kernel: RouteDeps['kernel'], deps: RouteDeps, e: ForwardableEvent): boolean {
  if (e.type === 'card.requested') return forwardCardRequested(res, deps, e);
  if (e.type === 'approval.requested') return forwardApprovalRequested(res, kernel, e);
  return false;
}

/** 新连接回放待答卡片（含 cardToken）；独立成函数以控制路由注册函数的规模。 */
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

export function registerEventRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, tracker } = deps;
  const connectionLimiter = deps.sseLimiter ?? new SseConnectionLimiter(Math.max(1, kernel.config.get<number>('sse.maxConnections', 8)));

  // ---------- 全局事件流（前端实时面板） ----------
  app.get('/api/events', (req, res) => {
    const tenantId = tenantIdOf(req);
    const sessionTenant = (sessionId: string) => deps.store.getSession(sessionId)?.tenantId;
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
    // 新连接回放未完成事项：审批是唯一“服务端在等、用户看不见”的状态，必须立刻亮卡
    try {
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
      replayPendingCards(res, deps, tenantId);
    } catch {
      /* 服务未就绪时静默：事件流本身仍可用 */
    }
    // SSE 心跳：长连接保活
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* 已关闭 */
      }
    }, 15000);
    const off = kernel.bus.on('*', (e) => {
      // M2 事件类型白名单：只转发前端实际消费的事件（见 SSE_EVENT_TYPES 注释）
      if (!SSE_EVENT_TYPES.has(e.type)) return;
      if (!sseEventVisible(e.type, e.data, tenantId, sessionTenant)) return;
      // 审批/卡片事件：转发时补一次性临时凭据（与连接回放、chat.ts 口径一致）。
      if (forwardTokenEvent(res, kernel, deps, e)) return;
      writeSseEvent(res, e.type, e.data, e.traceId);
    });
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      off();
      clearInterval(heartbeat);
      connectionLimiter.release(res);
      tracker?.onDisconnect(res);
      auditSseLifecycle(kernel, deps.store, 'disconnected', connectionId);
    };
    res.once('close', cleanup);
    auditSseLifecycle(kernel, deps.store, 'connected', connectionId);
  });
}
