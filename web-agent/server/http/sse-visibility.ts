// server/http/sse-visibility.ts —— SSE 事件白名单、租户可见性与帧写入
import type { Response } from 'express';

/** 只转发前端实际消费的事件；内部观测事件不进全局 SSE。 */
export const SSE_EVENT_TYPES = new Set([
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

/** SSE 单连接待发缓冲上限：write 返回 false 且超过该值则销毁连接。 */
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

/** 序列化一帧 SSE 事件（共享扇出时每事件只序列化一次）。 */
export function serializeSseEvent(type: string, data: unknown, traceId?: string): string | undefined {
  try {
    return `event: event\ndata: ${JSON.stringify({ type, traceId, data, ts: Date.now() })}\n\n`;
  } catch {
    return undefined;
  }
}

/** 正在 cork 合帧的连接：同 tick 的多次 write 合为一次底层写出，下一 tick 自动 uncork。 */
const corkedResponses = new WeakSet<Response>();

function corkForBatch(res: Response): void {
  const writable = res as Response & { cork?: () => void; uncork?: () => void };
  if (typeof writable.cork !== 'function' || typeof writable.uncork !== 'function') return;
  if (corkedResponses.has(res)) return;
  corkedResponses.add(res);
  try {
    writable.cork();
  } catch {
    corkedResponses.delete(res);
    return;
  }
  process.nextTick(() => {
    corkedResponses.delete(res);
    try {
      writable.uncork?.();
    } catch {
      /* 已关闭 */
    }
  });
}

/** 向一条 SSE 连接写已序列化的帧；背压或连接已关闭时静默处理。 */
export function writeSseFrame(res: Response, frame: string): void {
  try {
    corkForBatch(res);
    if (!res.write(frame) && res.writableLength > SSE_BACKPRESSURE_BYTES) res.destroy();
  } catch {
    /* 已关闭 */
  }
}

export function writeSseEvent(res: Response, type: string, data: unknown, traceId?: string): void {
  const frame = serializeSseEvent(type, data, traceId);
  if (frame) writeSseFrame(res, frame);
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
  if (isDefaultTenantEvent(type)) return tenantId === 'default';
  return true;
}
