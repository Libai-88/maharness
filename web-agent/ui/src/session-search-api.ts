import { api } from './http';
import type { Session } from './types';

export interface SessionSearchHit {
  sessionId: string;
  messageId?: string;
  kind: 'title' | 'message';
  snippet: string;
  score: number;
  session: Session;
}

export async function searchSessions(query: string, workspaceId?: string): Promise<SessionSearchHit[]> {
  const params = new URLSearchParams({ q: query, limit: '20' });
  if (workspaceId) params.set('workspaceId', workspaceId);
  const body = await api<{ results?: SessionSearchHit[] }>(`/api/sessions/search?${params.toString()}`);
  return Array.isArray(body.results) ? body.results : [];
}
