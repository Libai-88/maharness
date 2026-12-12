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
  /** 是否显式带了 offset；游标模式与 offset 互斥。 */
  offsetProvided: boolean;
  /** 只取指定工作区的会话；项目视图分页必须带它，否则第一页可能全是别的项目。 */
  workspaceId?: string;
  /** 空字符串表示首屏；非空为上一页返回的不透明游标。 */
  cursor?: string;
}

export function sessionPageParams(req: Request): SessionPageParams | null {
  const rawLimit = req.query.limit ?? req.get('x-maharness-limit');
  const rawCursor = req.query.cursor;
  const cursorMode = rawCursor !== undefined;
  if (rawLimit === undefined && !cursorMode) return null;
  const rawOffset = req.query.offset ?? req.get('x-maharness-offset');
  const rawWorkspace = req.query.workspaceId;
  const workspaceId = typeof rawWorkspace === 'string' && rawWorkspace.trim() ? rawWorkspace.trim() : undefined;
  return {
    limit: Math.min(200, Math.max(1, Math.trunc(Number(rawLimit) || 50))),
    offset: Math.max(0, Math.trunc(Number(rawOffset) || 0)),
    offsetProvided: rawOffset !== undefined,
    workspaceId,
    cursor: cursorMode ? (typeof rawCursor === 'string' ? rawCursor.trim() : '') : undefined,
  };
}
