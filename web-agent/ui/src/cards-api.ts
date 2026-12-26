// ui/src/cards-api.ts —— 通用交互卡片 API（question / secret / approval）。
import { api } from './api';
import type { CardListResponse, CardRespondResponse, CardSecretRequest, CardViewWire } from './generated/contracts';

export const CARD_TOKEN_HEADER = 'x-maharness-card-token';

export interface CardListFilter {
  sessionId?: string;
  codingSessionId?: string;
  kind?: string;
  status?: 'pending' | 'all' | string;
  limit?: number;
}

export interface CardAnswerInput {
  optionId?: string;
  text?: string;
}

export interface CardActionInput {
  answer?: CardAnswerInput;
  optionId?: string;
  text?: string;
  value?: string;
  approved?: boolean;
  reason?: string;
  action?: 'cancel' | string;
  cancel?: boolean;
  idempotencyKey?: string;
}

export const cardsApi = {
  list(filter: CardListFilter = {}) {
    const params = new URLSearchParams();
    if (filter.sessionId) params.set('sessionId', filter.sessionId);
    if (filter.codingSessionId) params.set('codingSessionId', filter.codingSessionId);
    if (filter.kind) params.set('kind', filter.kind);
    if (filter.status) params.set('status', filter.status);
    if (filter.limit) params.set('limit', String(filter.limit));
    const query = params.toString();
    return api<CardListResponse>(`/api/cards${query ? `?${query}` : ''}`);
  },
  respond(id: string, action: CardActionInput, cardToken?: string) {
    const headers: Record<string, string> = {};
    if (cardToken) headers[CARD_TOKEN_HEADER] = cardToken;
    return api<CardRespondResponse>(`/api/cards/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...action, idempotencyKey: action.idempotencyKey ?? crypto.randomUUID() }),
    });
  },
  requestSecret(input: CardSecretRequest) {
    return api<CardRespondResponse>('/api/cards/secret-request', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};

export type { CardViewWire };
