// core/chat/card-types.ts —— 通用交互卡片的共享类型（question / secret）。
type CardKind = 'question' | 'secret';
export type CardSettleStatus = 'answered' | 'submitted' | 'expired' | 'cancelled';

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
}

export interface PendingQuestionCard {
  id: string;
  kind: 'question';
  status: 'pending';
  title: string;
  body: string;
  payload: { options: QuestionOption[]; allowFreeText: boolean };
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  tenantId: string;
  createdAt: number;
  expiresAt: number;
}

export interface PendingSecretCard {
  id: string;
  kind: 'secret';
  status: 'pending';
  title: string;
  body?: string;
  payload: { secretRef: string };
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  tenantId: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingCard = PendingQuestionCard | PendingSecretCard;

export interface CardOwner {
  tenantId: string;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
}

export interface QuestionInput {
  title?: string;
  question: string;
  options: unknown;
  allowFreeText?: boolean;
  timeoutMs?: number;
  owner: CardOwner;
}

export interface SecretInput {
  title: string;
  description?: string;
  secretRef: string;
  timeoutMs?: number;
  owner: CardOwner;
}

export interface QuestionAnswer {
  optionId?: string;
  text?: string;
}

export interface CardOutcome {
  cardId?: string;
  status: CardSettleStatus;
  result?: Record<string, unknown>;
  error?: string;
}

export type CardResponse =
  | { ok: true; duplicate?: boolean; status: CardSettleStatus; result?: Record<string, unknown> }
  | { ok: false; code: string; error: string; status?: CardSettleStatus };

export interface CardResolveEvent {
  id: string;
  kind: CardKind;
  status: CardSettleStatus;
  result?: Record<string, unknown>;
  error?: string;
  tenantId: string;
  sessionId?: string;
}
