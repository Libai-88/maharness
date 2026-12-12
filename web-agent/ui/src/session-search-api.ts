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

export interface SessionSearchOptions {
  workspaceId?: string;
  includeArchived?: boolean;
}

export async function searchSessions(query: string, options: SessionSearchOptions = {}): Promise<SessionSearchHit[]> {
  const params = new URLSearchParams({ q: query, limit: '20' });
  if (options.workspaceId) params.set('workspaceId', options.workspaceId);
  if (options.includeArchived) params.set('includeArchived', '1');
  const body = await api<{ results?: SessionSearchHit[] }>(`/api/sessions/search?${params.toString()}`);
  return Array.isArray(body.results) ? body.results : [];
}
