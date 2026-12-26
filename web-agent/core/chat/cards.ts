// core/chat/cards.ts —— 通用交互卡片板（question / secret，审批卡继续复用 ApprovalBoard）。
// 规则：首答胜出（单进程内同步删 pending）、同幂等键重放返回原结果、超时/取消落定并通知宿主。
// 密钥值不进入本板：服务端先写入本地加密保管库，再只把 secretRef/masked 交回等待方。
import { randomUUID } from 'node:crypto';
import type {
  CardOutcome,
  CardResolveEvent,
  CardResponse,
  CardSettleStatus,
  PendingCard,
  PendingQuestionCard,
  PendingSecretCard,
  QuestionAnswer,
  QuestionInput,
  QuestionOption,
  SecretInput,
} from './card-types';

interface PendingRecord {
  card: PendingCard;
  resolve: (outcome: CardOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SettledRecord {
  status: CardSettleStatus;
  result?: Record<string, unknown>;
  error?: string;
  idempotencyKey?: string;
  tenantId: string;
  at: number;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30 * 60_000;
const SETTLED_KEEP_MS = 15 * 60_000;
const SECRET_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;

function clampTimeout(value: unknown): number {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(minutes)));
}

const OPTION_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

function parseQuestionOption(item: unknown, index: number): { option: QuestionOption } | { error: string } {
  const record = typeof item === 'object' && item ? (item as Record<string, unknown>) : undefined;
  const rawLabel = typeof item === 'string' ? item : record?.label;
  const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!label || label.length > 120) return { error: '每个选项都需要 1–120 字的 label' };
  const rawDescription = record?.description;
  const description = typeof rawDescription === 'string' ? rawDescription.trim().slice(0, 240) : undefined;
  const rawId = record?.id;
  const id = typeof rawId === 'string' && OPTION_ID_RE.test(rawId) ? rawId : `opt_${index + 1}`;
  return { option: { id, label, ...(description ? { description } : {}) } };
}

/** 把模型给的字符串数组或对象数组统一成 ≥2 个不同选项；不合法时返回错误文本。 */
export function normalizeQuestionOptions(raw: unknown): { options: QuestionOption[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'options 必须是至少 2 个不同选项的数组' };
  const options: QuestionOption[] = [];
  const seen = new Set<string>();
  for (const [index, item] of raw.slice(0, 8).entries()) {
    const parsed = parseQuestionOption(item, index);
    if ('error' in parsed) return parsed;
    const key = parsed.option.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (options.some((option) => option.id === parsed.option.id)) return { error: '选项 id 不能重复' };
    options.push(parsed.option);
  }
  if (options.length < 2) return { error: '至少需要 2 个不同的选项' };
  return { options };
}

export function normalizeSecretRef(raw: unknown): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !SECRET_REF_RE.test(value) || value.includes('..')) return undefined;
  return value;
}

export class CardBoard {
  onRegister?: (card: PendingCard) => void;
  onResolve?: (event: CardResolveEvent) => void;
  private readonly pending = new Map<string, PendingRecord>();
  private readonly settled = new Map<string, SettledRecord>();

  /** 注册问题卡并等待答案；onRegister 在等待前触发，便于工具把 card_required 写进 Run 事件流。 */
  askQuestion(input: QuestionInput, onRegister?: (card: PendingCard) => void, signal?: AbortSignal): Promise<CardOutcome> {
    const question = String(input.question ?? '').trim();
    if (!question || question.length > 1000) {
      return Promise.resolve({ status: 'cancelled', error: '问题需要 1–1000 字' });
    }
    const normalized = normalizeQuestionOptions(input.options);
    if ('error' in normalized) return Promise.resolve({ status: 'cancelled', error: normalized.error });
    const timeoutMs = clampTimeout(input.timeoutMs);
    const card: PendingQuestionCard = this.buildQuestionCard(input, question, normalized.options, timeoutMs);
    return this.register(card, onRegister, signal);
  }

  /** 注册密钥卡并等待宿主提交结果；值本身永远不经过这个板。 */
  askSecret(input: SecretInput, onRegister?: (card: PendingCard) => void, signal?: AbortSignal): Promise<CardOutcome> {
    const secretRef = normalizeSecretRef(input.secretRef);
    const title = String(input.title ?? '')
      .trim()
      .slice(0, 120);
    if (!secretRef) return Promise.resolve({ status: 'cancelled', error: 'secretRef 格式不合法（仅字母数字 . _ / -，≤80 字符）' });
    if (!title) return Promise.resolve({ status: 'cancelled', error: '缺少密钥卡片标题' });
    const card: PendingSecretCard = {
      id: `card_${randomUUID()}`,
      kind: 'secret',
      status: 'pending',
      title,
      ...(input.description?.trim() ? { body: input.description.trim().slice(0, 500) } : {}),
      payload: { secretRef },
      ...input.owner,
      createdAt: Date.now(),
      expiresAt: Date.now() + clampTimeout(input.timeoutMs),
    };
    return this.register(card, onRegister, signal);
  }

  /** 供 UI 主动发起密钥请求（无工具等待方）；仍走统一 pending/settled 生命周期。 */
  createSecretRequest(input: Omit<SecretInput, 'timeoutMs'>, onRegister?: (card: PendingCard) => void): PendingCard | { error: string } {
    const secretRef = normalizeSecretRef(input.secretRef);
    const title = String(input.title ?? '')
      .trim()
      .slice(0, 120);
    if (!secretRef) return { error: 'secretRef 格式不合法' };
    if (!title) return { error: '缺少密钥卡片标题' };
    const card: PendingSecretCard = {
      id: `card_${randomUUID()}`,
      kind: 'secret',
      status: 'pending',
      title,
      ...(input.description?.trim() ? { body: input.description.trim().slice(0, 500) } : {}),
      payload: { secretRef },
      ...input.owner,
      createdAt: Date.now(),
      expiresAt: Date.now() + DEFAULT_TIMEOUT_MS,
    };
    this.register(card, onRegister);
    return card;
  }

  private buildQuestionCard(input: QuestionInput, question: string, options: QuestionOption[], timeoutMs: number): PendingQuestionCard {
    const title = (input.title?.trim() || question.slice(0, 48)).slice(0, 120);
    return {
      id: `card_${randomUUID()}`,
      kind: 'question',
      status: 'pending',
      title,
      body: question,
      payload: { options, allowFreeText: input.allowFreeText !== false },
      ...input.owner,
      createdAt: Date.now(),
      expiresAt: Date.now() + timeoutMs,
    };
  }

  private register(card: PendingCard, onRegister?: (card: PendingCard) => void, signal?: AbortSignal): Promise<CardOutcome> {
    return new Promise<CardOutcome>((resolve) => {
      if (signal?.aborted) {
        resolve({ status: 'cancelled', error: '任务已取消' });
        return;
      }
      const onAbort = () => this.cancel(card.id, { tenantId: card.tenantId, reason: '任务已取消' });
      const timer = setTimeout(() => this.expire(card.id), Math.max(0, card.expiresAt - Date.now()));
      timer.unref?.();
      this.pending.set(card.id, {
        card,
        resolve: (outcome) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        },
        timer,
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      onRegister?.(card);
      this.onRegister?.(card);
    });
  }

  getPending(id: string): PendingCard | undefined {
    return this.pending.get(id)?.card;
  }

  listPending(filter: { tenantId?: string; sessionId?: string; codingSessionId?: string } = {}): PendingCard[] {
    const result: PendingCard[] = [];
    for (const record of this.pending.values()) {
      if (filter.tenantId && record.card.tenantId !== filter.tenantId) continue;
      if (filter.sessionId && record.card.sessionId !== filter.sessionId) continue;
      if (filter.codingSessionId && record.card.codingSessionId !== filter.codingSessionId) continue;
      result.push(record.card);
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  }

  respondQuestion(id: string, input: { answer: QuestionAnswer; idempotencyKey?: string; tenantId?: string }): CardResponse {
    const replay = this.settledResponse(id, input.tenantId, input.idempotencyKey);
    if (replay) return replay;
    const pending = this.pending.get(id)?.card;
    if (!pending) return this.missingResponse(id);
    if (pending.kind !== 'question') return { ok: false, code: 'CARD_KIND_MISMATCH', error: '这不是问题卡片' };
    if (input.tenantId && pending.tenantId !== input.tenantId) return tenantMismatch();
    const validated = this.validateAnswer(pending, input.answer);
    if ('error' in validated) return { ok: false, code: 'CARD_INVALID_ANSWER', error: validated.error };
    return this.settle(id, 'answered', validated.result, undefined, input.idempotencyKey);
  }

  /** 服务端已把密钥写入保管库后调用；只记录引用与掩码。 */
  submitSecret(
    id: string,
    result: { secretRef: string; masked: string },
    input: { idempotencyKey?: string; tenantId?: string } = {},
  ): CardResponse {
    const replay = this.settledResponse(id, input.tenantId, input.idempotencyKey);
    if (replay) return replay;
    const pending = this.pending.get(id)?.card;
    if (!pending) return this.missingResponse(id);
    if (pending.kind !== 'secret') return { ok: false, code: 'CARD_KIND_MISMATCH', error: '这不是密钥卡片' };
    if (input.tenantId && pending.tenantId !== input.tenantId) return tenantMismatch();
    if (pending.payload.secretRef !== result.secretRef) {
      return { ok: false, code: 'CARD_INVALID_ANSWER', error: '密钥引用与卡片不一致' };
    }
    return this.settle(id, 'submitted', { secretRef: result.secretRef, masked: result.masked }, undefined, input.idempotencyKey);
  }

  cancel(id: string, input: { tenantId?: string; reason?: string; idempotencyKey?: string } = {}): CardResponse {
    const replay = this.settledResponse(id, input.tenantId, input.idempotencyKey);
    if (replay) return replay;
    const pending = this.pending.get(id)?.card;
    if (!pending) return this.missingResponse(id);
    if (input.tenantId && pending.tenantId !== input.tenantId) return tenantMismatch();
    return this.settle(id, 'cancelled', undefined, input.reason || '用户关闭了卡片', input.idempotencyKey);
  }

  private validateAnswer(card: PendingQuestionCard, answer: QuestionAnswer): { result: Record<string, unknown> } | { error: string } {
    const optionId = typeof answer.optionId === 'string' ? answer.optionId.trim() : '';
    const text = typeof answer.text === 'string' ? answer.text.trim() : '';
    if (text.length > 1000) return { error: '回答文本过长（≤1000 字符）' };
    if (!optionId && !text) return { error: '请选择一个选项或填写回答' };
    const option = optionId ? card.payload.options.find((item) => item.id === optionId) : undefined;
    if (optionId && !option) return { error: '选项不存在或不适用于这张卡片' };
    if (text && !card.payload.allowFreeText) return { error: '这张卡片不允许自由文本回答' };
    return {
      result: {
        ...(option ? { optionId: option.id, label: option.label } : {}),
        ...(text ? { text } : {}),
      },
    };
  }

  private settle(
    id: string,
    status: CardSettleStatus,
    result: Record<string, unknown> | undefined,
    error: string | undefined,
    idempotencyKey?: string,
  ): CardResponse {
    const record = this.pending.get(id);
    if (!record) return this.missingResponse(id);
    this.pending.delete(id);
    clearTimeout(record.timer);
    this.settled.set(id, {
      status,
      ...(result ? { result } : {}),
      ...(error ? { error } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      tenantId: record.card.tenantId,
      at: Date.now(),
    });
    record.resolve({ cardId: id, status, ...(result ? { result } : {}), ...(error ? { error } : {}) });
    this.onResolve?.({
      id,
      kind: record.card.kind,
      status,
      ...(result ? { result } : {}),
      ...(error ? { error } : {}),
      tenantId: record.card.tenantId,
      ...(record.card.sessionId ? { sessionId: record.card.sessionId } : {}),
    });
    return { ok: true, status, ...(result ? { result } : {}) };
  }

  private expire(id: string): void {
    if (!this.pending.has(id)) return;
    this.settle(id, 'expired', undefined, '卡片已超时过期');
  }

  private settledResponse(id: string, tenantId: string | undefined, idempotencyKey: string | undefined): CardResponse | undefined {
    const settled = this.settled.get(id);
    if (!settled) return undefined;
    if (tenantId && settled.tenantId !== tenantId) return tenantMismatch();
    if (idempotencyKey && settled.idempotencyKey === idempotencyKey) {
      return { ok: true, duplicate: true, status: settled.status, ...(settled.result ? { result: settled.result } : {}) };
    }
    if (settled.status === 'answered' || settled.status === 'submitted') {
      return { ok: false, code: 'CARD_ALREADY_ANSWERED', error: '该卡片已由首答确定，不能再次修改', status: settled.status };
    }
    if (settled.status === 'expired') {
      return { ok: false, code: 'CARD_EXPIRED', error: settled.error ?? '卡片已超时过期', status: 'expired' };
    }
    return { ok: false, code: 'CARD_CANCELLED', error: settled.error ?? '卡片已取消', status: 'cancelled' };
  }

  private missingResponse(id: string): CardResponse {
    if (this.pending.has(id)) return { ok: false, code: 'CARD_BUSY', error: '卡片正在处理' };
    return { ok: false, code: 'CARD_NOT_FOUND', error: '卡片不存在或已被收起，请刷新后重试' };
  }

  /** 测试用：立即让所有挂起卡片过期。 */
  expireAll(): void {
    for (const id of [...this.pending.keys()]) this.expire(id);
  }

  pruneSettled(now = Date.now()): void {
    for (const [id, record] of this.settled) {
      if (now - record.at > SETTLED_KEEP_MS) this.settled.delete(id);
    }
  }
}

function tenantMismatch(): CardResponse {
  return { ok: false, code: 'CARD_TENANT_MISMATCH', error: '卡片不属于当前租户' };
}

export const globalCardBoard = new CardBoard();
