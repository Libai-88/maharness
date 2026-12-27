// ui/src/coding-api.ts —— 本地 CodingSession API 客户端。
import { api } from './api';
import type {
  CodingActionResponse,
  CodingActionWire,
  CodingCleanupResponse,
  CodingDiffResponse,
  CodingRoundResponse,
  CodingRoundRollbackResponse,
  CodingSessionDetailResponse,
  CodingSessionsResponse,
  CodingSessionWire,
} from './generated/contracts';

export interface CreateCodingSessionInput {
  workspaceId: string;
  title?: string;
  baseBranch?: string;
  sessionId?: string;
}

export interface StartCodingRoundInput {
  objective: string;
  engineId?: string;
  timeoutMinutes?: number;
}

export interface CodingSessionListOptions {
  q?: string;
  status?: 'all' | 'active' | 'merged';
}

export interface CodingActionInput {
  remote?: string;
  tokenRef?: string;
  baseBranch?: string;
  title?: string;
  body?: string;
  deleteRemote?: boolean;
}

export const codingApi = {
  listSessions: (options: CodingSessionListOptions = {}) => {
    const params = new URLSearchParams();
    const q = options.q?.trim();
    if (q) params.set('q', q);
    if (options.status && options.status !== 'all') params.set('status', options.status);
    const suffix = params.toString();
    return api<CodingSessionsResponse>(`/api/coding/sessions${suffix ? `?${suffix}` : ''}`);
  },
  createSession: (input: CreateCodingSessionInput) =>
    api<{ session: CodingSessionWire }>('/api/coding/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getSession: (id: string) => api<CodingSessionDetailResponse>(`/api/coding/sessions/${encodeURIComponent(id)}`),
  getDiff: (id: string) => api<CodingDiffResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/diff`),
  startRound: (id: string, input: StartCodingRoundInput) =>
    api<CodingRoundResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/rounds`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  finishRound: (id: string, roundId: string, summary?: string) =>
    api<CodingRoundResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}/finish`, {
      method: 'POST',
      body: JSON.stringify(summary ? { summary } : {}),
    }),
  cancelRound: (id: string, roundId: string) =>
    api<CodingRoundResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getRoundDiff: (id: string, roundId: string) =>
    api<CodingDiffResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}/diff`),
  rollbackRound: (id: string, roundId: string) =>
    api<CodingRoundRollbackResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),
  requestAction: (id: string, action: CodingActionWire, input: CodingActionInput = {}) =>
    api<CodingActionResponse>(`/api/coding/sessions/${encodeURIComponent(id)}/actions/${action}`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  cleanupSession: (id: string, confirmBranch: string) =>
    api<CodingCleanupResponse>(`/api/coding/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmBranch }),
    }),
};
