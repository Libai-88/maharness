// server/routes/events-fanout.ts —— 单总线监听向全部 /api/events 客户端扇出
import type { Response } from 'express';
import { APPROVAL_TIMEOUT } from '../host/adapters/chat';
import { approvalTokens } from './approvals';
import { getChatRuntime, type RouteDeps } from './shared';
import { SSE_EVENT_TYPES, serializeSseEvent, sseEventVisible, writeSseFrame } from '../http/sse-visibility';

interface ForwardableEvent {
  type: string;
  data?: unknown;
  traceId?: string;
}

function tokenEventPayload(kernel: RouteDeps['kernel'], deps: RouteDeps, e: ForwardableEvent): Record<string, unknown> | undefined {
  const d = (e.data ?? {}) as Record<string, unknown>;
  if (e.type === 'card.requested') {
    const cardId = typeof d.cardId === 'string' ? d.cardId : undefined;
    const token = cardId && deps.cards ? deps.cards.issueToken(cardId) : undefined;
    return { ...d, ...(token ? { cardToken: token } : {}) };
  }
  const approvalId = typeof d.approvalId === 'string' ? d.approvalId : undefined;
  if (!approvalId) return undefined;
  const live = getChatRuntime(kernel)
    ?.listApprovals()
    .find((a) => a.id === approvalId);
  const sessionId = (typeof d.sessionId === 'string' ? d.sessionId : undefined) ?? live?.sessionId;
  const expiresAt = live?.expiresAt ?? Date.now() + APPROVAL_TIMEOUT;
  return {
    ...d,
    sessionId,
    runId: d.runId ?? live?.runId,
    parentRunId: d.parentRunId ?? live?.parentRunId,
    approvalSource: live?.approvalSource,
    createdAt: d.createdAt ?? live?.createdAt,
    expiresAt,
    approvalToken: approvalTokens.issue(approvalId, sessionId, expiresAt),
  };
}

/** 会话归属租户缓存（租户归属不可变，LRU 上限防长驻内存膨胀）。 */
class SessionTenantCache {
  private readonly cache = new Map<string, string>();

  constructor(private readonly lookup: (sessionId: string) => string | undefined) {}

  resolve = (sessionId: string): string | undefined => {
    const cached = this.cache.get(sessionId);
    if (cached !== undefined) {
      this.cache.delete(sessionId);
      this.cache.set(sessionId, cached);
      return cached;
    }
    const value = this.lookup(sessionId);
    if (value !== undefined) {
      this.cache.set(sessionId, value);
      if (this.cache.size > 2048) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
    }
    return value;
  };
}

class SseFanoutHub {
  private readonly clients = new Map<Response, string>();
  private readonly tenants: SessionTenantCache;
  private offBus?: () => void;
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(
    private readonly kernel: RouteDeps['kernel'],
    private readonly deps: RouteDeps,
  ) {
    this.tenants = new SessionTenantCache((id) => deps.store.getSession(id)?.tenantId);
  }

  add(res: Response, tenantId: string): void {
    this.clients.set(res, tenantId);
    if (!this.offBus) this.start();
  }

  remove(res: Response): void {
    this.clients.delete(res);
    if (this.clients.size === 0) this.stop();
  }

  private start(): void {
    this.offBus = this.kernel.bus.on('*', (e) => this.broadcast(e));
    this.heartbeat = setInterval(() => {
      for (const client of this.clients.keys()) {
        try {
          client.write(': ping\n\n');
        } catch {
          /* 已关闭 */
        }
      }
    }, 15000);
  }

  private stop(): void {
    this.offBus?.();
    this.offBus = undefined;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private broadcast(e: ForwardableEvent): void {
    if (this.clients.size === 0 || !SSE_EVENT_TYPES.has(e.type)) return;
    const data =
      (e.type === 'card.requested' || e.type === 'approval.requested' ? tokenEventPayload(this.kernel, this.deps, e) : undefined) ?? e.data;
    const frame = serializeSseEvent(e.type, data, e.traceId);
    if (!frame) return;
    const visibilityByTenant = new Map<string, boolean>();
    for (const [client, tenant] of this.clients) {
      let visible = visibilityByTenant.get(tenant);
      if (visible === undefined) {
        visible = sseEventVisible(e.type, data, tenant, this.tenants.resolve);
        visibilityByTenant.set(tenant, visible);
      }
      if (visible) writeSseFrame(client, frame);
    }
  }
}

export function createSseFanoutHub(kernel: RouteDeps['kernel'], deps: RouteDeps): SseFanoutHub {
  return new SseFanoutHub(kernel, deps);
}
