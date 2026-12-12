/** 会话分页请求；兼容旧服务返回全量数组的形态。 */
import { api } from './http';
import type { Session, SessionPage } from './types';

export async function fetchSessionPage(limit = 50, offset = 0): Promise<SessionPage> {
  try {
    const result = await api<SessionPage | Session[]>('/api/sessions', {
      headers: { 'x-maharness-limit': String(limit), 'x-maharness-offset': String(offset) },
    });
    if (Array.isArray(result)) {
      const hasMore = result.length >= limit;
      return { sessions: result, total: offset + result.length + (hasMore ? 1 : 0), nextOffset: offset + result.length, hasMore };
    }
    if (result && Array.isArray(result.sessions)) return result;
  } catch {
    /* 旧服务：回退到完整列表，保持兼容 */
  }
  const rows = await api<Session[]>('/api/sessions');
  return { sessions: rows, total: rows.length, nextOffset: rows.length, hasMore: false };
}

export function fetchSession(id: string): Promise<Session> {
  return api<Session>(`/api/sessions/${encodeURIComponent(id)}`);
}
