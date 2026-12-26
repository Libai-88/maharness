// server/cards/cards-types.ts —— 卡片宿主服务对外视图、请求体与纯映射函数。
import type { CardRow, CardStatus } from '../store/cards-repo';

export interface CardView {
  id: string;
  kind: CardRow['kind'];
  status: CardStatus;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  cardToken?: string;
}

export interface CardActionBody {
  answer?: { optionId?: string; text?: string };
  optionId?: string;
  text?: string;
  value?: string;
  approved?: boolean;
  reason?: string;
  idempotencyKey?: string;
  action?: string;
  cancel?: boolean;
}

export interface CardActionResult {
  status: number;
  body: { ok?: boolean; duplicate?: boolean; error?: string; code?: string; card?: CardView };
}

export interface ApprovalCardDecision {
  cardId: string;
  tenantId: string;
  approved: boolean;
  status: 'approved' | 'rejected' | 'expired' | 'cancelled';
}

export interface CreateApprovalCardInput {
  tenantId: string;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  codingSessionId?: string;
  sessionId?: string;
  ttlMs?: number;
}

export function toView(row: CardRow, token?: string): CardView {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    title: row.title,
    ...(row.body ? { body: row.body } : {}),
    payload: row.payload,
    ...(row.result ? { result: row.result } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
    ...(row.codingSessionId ? { codingSessionId: row.codingSessionId } : {}),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
    ...(token ? { cardToken: token } : {}),
  };
}

export function fail(status: number, code: string, error: string): CardActionResult {
  return { status, body: { ok: false, code, error } };
}

export function mapCoreError(response: { code?: string; error?: string; status?: string }): CardActionResult {
  const code = response.code ?? 'CARD_ERROR';
  const error = response.error ?? '卡片响应失败';
  if (code === 'CARD_NOT_FOUND' || code === 'CARD_TENANT_MISMATCH') return fail(404, code, error);
  if (code === 'CARD_INVALID_ANSWER' || code === 'CARD_KIND_MISMATCH') return fail(400, code, error);
  if (code === 'CARD_EXPIRED') return fail(410, code, error);
  if (code === 'CARD_ALREADY_ANSWERED' || code === 'CARD_CANCELLED' || code === 'CARD_BUSY') return fail(409, code, error);
  return fail(400, code, error);
}
