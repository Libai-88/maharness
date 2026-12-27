// ui/src/utils/wave54-api.ts —— Wave 5.4 API 客户端（卡片历史 / 审计保留 / 密钥使用追溯）。
import { api } from '../http';

export interface HistoryCard {
  id: string;
  kind: 'question' | 'secret' | 'approval';
  status: string;
  title: string;
  body?: string;
  sessionId?: string;
  codingSessionId?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  error?: string;
}

export interface CardHistoryQuery {
  q?: string;
  kind?: string;
  status?: string;
  before?: number | null;
  limit?: number;
}

export interface CardHistoryResponse {
  cards: HistoryCard[];
  total: number;
  nextBefore: number | null;
  statusCounts: Record<string, number>;
}

export interface AuditRetentionPolicy {
  retentionDays: number;
  maxRows: number;
}

export interface AuditRetentionPreview {
  totalBefore: number;
  byAge: number;
  byOverflow: number;
  totalToDelete: number;
  remainingAfter: number;
}

export interface SecretUsageEvent {
  id: number;
  occurredAt?: number;
  subject?: string;
  capability?: string;
  object?: string;
  reason?: string;
}

export function fetchCardHistory(params: CardHistoryQuery): Promise<CardHistoryResponse> {
  const sp = new URLSearchParams();
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.kind && params.kind !== 'all') sp.set('kind', params.kind);
  if (params.status && params.status !== 'all') sp.set('status', params.status);
  if (params.before) sp.set('before', String(params.before));
  sp.set('limit', String(params.limit ?? 30));
  return api<CardHistoryResponse>(`/api/cards/history?${sp.toString()}`);
}

export const wave54Api = {
  fetchCardHistory,
  expireCards: () => api<{ ok: boolean; expired: number }>('/api/cards/history/expire', { method: 'POST', body: '{}' }),
  pruneCards: (olderThanDays: number) =>
    api<{ ok: boolean; pruned: number }>('/api/cards/history/prune', {
      method: 'POST',
      body: JSON.stringify({ olderThanDays }),
    }),
  getAuditRetention: () => api<{ policy: AuditRetentionPolicy; preview: AuditRetentionPreview | null }>('/api/security/audit/retention'),
  previewAuditRetention: (policy: AuditRetentionPolicy) =>
    api<{ policy: AuditRetentionPolicy; preview: AuditRetentionPreview | null }>('/api/security/audit/retention/preview', {
      method: 'POST',
      body: JSON.stringify(policy),
    }),
  saveAuditRetention: (policy: AuditRetentionPolicy) =>
    api<{ ok: boolean; policy: AuditRetentionPolicy }>('/api/security/audit/retention', {
      method: 'PUT',
      body: JSON.stringify(policy),
    }),
  pruneAuditRetention: (policy: AuditRetentionPolicy) =>
    api<{ ok: boolean; deleted: number; remaining: number }>('/api/security/audit/retention/prune', {
      method: 'POST',
      body: JSON.stringify({ policy }),
    }),
  secretUsage: (filter: { secretRef?: string; cardId?: string; codingSessionId?: string }) => {
    const sp = new URLSearchParams();
    if (filter.secretRef?.trim()) sp.set('secretRef', filter.secretRef.trim());
    if (filter.cardId?.trim()) sp.set('cardId', filter.cardId.trim());
    if (filter.codingSessionId?.trim()) sp.set('codingSessionId', filter.codingSessionId.trim());
    const qs = sp.toString();
    return api<{ events: SecretUsageEvent[]; total: number }>(`/api/security/secrets/usage${qs ? `?${qs}` : ''}`);
  },
};

export const CARD_STATUS_LABEL: Record<string, string> = {
  pending: '待处理',
  answered: '已回答',
  submitted: '已提交',
  approved: '已批准',
  rejected: '已拒绝',
  executed: '已执行',
  expired: '已过期',
  cancelled: '已取消',
  failed: '失败',
};
