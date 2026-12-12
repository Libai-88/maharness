/**
 * server/routes/session-list.ts —— 会话列表分页参数。
 *
 * 独立文件：GET /api/sessions 的默认行为仍是全量数组（兼容旧客户端），
 * 只有带 limit（query 或 x-maharness-limit）时才走分页。
 */
import type { Request } from 'express';

export interface SessionPageParams {
  limit: number;
  offset: number;
}

export function sessionPageParams(req: Request): SessionPageParams | null {
  const rawLimit = req.query.limit ?? req.get('x-maharness-limit');
  if (rawLimit === undefined) return null;
  const rawOffset = req.query.offset ?? req.get('x-maharness-offset');
  return {
    limit: Math.min(200, Math.max(1, Math.trunc(Number(rawLimit) || 50))),
    offset: Math.max(0, Math.trunc(Number(rawOffset) || 0)),
  };
}
