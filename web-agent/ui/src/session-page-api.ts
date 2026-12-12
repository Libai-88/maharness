/** 会话游标分页请求；首屏传 cursor=''，旧服务返回数组时降级为单页完整列表。 */
import { api } from './http';
import type { Session, SessionPage } from './types';

export async function fetchSessionPage(limit = 50, cursor: string | null = null, workspaceId?: string): Promise<SessionPage> {
  const params = new URLSearchParams({ limit: String(limit), cursor: cursor ?? '' });
  if (workspaceId) params.set('workspaceId', workspaceId);
  try {
    const result = await api<SessionPage | Session[]>(`/api/sessions?${params.toString()}`, {
      headers: { 'x-maharness-limit': String(limit) },
    });
    if (Array.isArray(result)) {
      return { sessions: result, total: result.length, nextCursor: null, hasMore: false };
    }
    if (result && Array.isArray(result.sessions)) return { ...result, nextCursor: result.nextCursor ?? null };
  } catch {
    /* 旧服务：回退到完整列表，保持兼容 */
  }
  const rows = await api<Session[]>(`/api/sessions${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  return { sessions: rows, total: rows.length, nextCursor: null, hasMore: false };
}

export function fetchSession(id: string): Promise<Session> {
  return api<Session>(`/api/sessions/${encodeURIComponent(id)}`);
}
