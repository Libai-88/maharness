// server/cards/approval-cards.ts —— 审批卡（CodingSession 动作）的等待者、超时与终态回写。
import { randomUUID } from 'node:crypto';
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { CardRow, CardStatus } from '../store/cards-repo';
import {
  type ApprovalCardDecision,
  type CardActionBody,
  type CardActionResult,
  type CardView,
  type CreateApprovalCardInput,
  fail,
  toView,
} from './cards-types';

const APPROVAL_TTL_MS = 10 * 60_000;
const MIN_TTL_MS = 15_000;
const MAX_TTL_MS = 30 * 60_000;

interface PendingApprovalCard {
  tenantId: string;
  sessionId?: string;
  codingSessionId?: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (decision: ApprovalCardDecision) => void;
}

export interface ApprovalCardWaiter {
  tenantId: string;
  resolve: (decision: ApprovalCardDecision) => void;
}

export interface ApprovalCardHooks {
  expireRow(row: CardRow, reason: string): CardRow;
  emitRequested(row: CardRow): void;
  emitResolved(row: CardRow): void;
}

export class ApprovalCardRegistry {
  private readonly pending = new Map<string, PendingApprovalCard>();

  constructor(
    private readonly kernel: Kernel,
    private readonly store: Store,
    private readonly hooks: ApprovalCardHooks,
  ) {}

  has(id: string): boolean {
    return this.pending.has(id);
  }

  /** 清掉某卡片的等待者并返回用于 resolve 终态的句柄（用于过期/取消）。 */
  take(id: string): ApprovalCardWaiter | undefined {
    const waiter = this.pending.get(id);
    if (!waiter) return undefined;
    clearTimeout(waiter.timer);
    this.pending.delete(id);
    return waiter;
  }

  cancelAll(): void {
    for (const [id, waiter] of [...this.pending]) {
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.resolve({ cardId: id, tenantId: waiter.tenantId, approved: false, status: 'cancelled' });
    }
  }

  /** 发起审批卡并返回等待决策的 Promise（由 CodingService 消费）。 */
  create(input: CreateApprovalCardInput): { cardId: string; decision: Promise<ApprovalCardDecision> } {
    const ttl = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.floor(input.ttlMs ?? APPROVAL_TTL_MS)));
    const id = `card_${randomUUID()}`;
    const now = Date.now();
    const row = this.store.cards.insert({
      id,
      tenantId: input.tenantId,
      kind: 'approval',
      status: 'pending',
      title: input.title.slice(0, 160),
      ...(input.body ? { body: input.body.slice(0, 2000) } : {}),
      payload: input.payload,
      ...(input.codingSessionId ? { codingSessionId: input.codingSessionId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      createdAt: now,
      expiresAt: now + ttl,
    });
    let resolveDecision!: (decision: ApprovalCardDecision) => void;
    const decision = new Promise<ApprovalCardDecision>((resolve) => {
      resolveDecision = resolve;
    });
    const timer = setTimeout(() => {
      const current = this.store.cards.get(id);
      if (!current || current.status !== 'pending') return;
      this.hooks.expireRow(current, '审批卡片已超时过期');
    }, ttl);
    timer.unref?.();
    this.pending.set(id, {
      tenantId: input.tenantId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.codingSessionId ? { codingSessionId: input.codingSessionId } : {}),
      expiresAt: now + ttl,
      timer,
      resolve: resolveDecision,
    });
    this.hooks.emitRequested(row);
    return { cardId: id, decision };
  }

  respond(row: CardRow, body: CardActionBody, key?: string): CardActionResult {
    const waiter = this.pending.get(row.id);
    if (!waiter) return fail(410, 'CARD_EXPIRED', '审批卡片已失效，请重新发起');
    if (typeof body.approved !== 'boolean') return fail(400, 'CARD_INVALID_ANSWER', '缺少 approved 布尔值');
    const approved = body.approved;
    const result = { approved, ...(body.reason ? { reason: String(body.reason).slice(0, 500) } : {}) };
    clearTimeout(waiter.timer);
    this.pending.delete(row.id);
    const status: CardStatus = approved ? 'approved' : 'rejected';
    const changed = this.store.cards.settle(row.id, status, result, undefined, key);
    const fresh = this.store.cards.get(row.id) ?? { ...row, status, result, resolvedAt: Date.now() };
    if (changed) this.hooks.emitResolved(fresh);
    waiter.resolve({ cardId: row.id, tenantId: row.tenantId, approved, status: approved ? 'approved' : 'rejected' });
    return { status: 200, body: { ok: true, card: toView(fresh) } };
  }

  /** 审批通过并执行完成后回写终态（executed / failed）。 */
  finalize(cardId: string, status: 'executed' | 'failed', result?: Record<string, unknown>, error?: string): CardView | undefined {
    const changed = this.store.cards.finalize(cardId, status, result, error);
    const row = this.store.cards.get(cardId);
    if (row && changed) {
      this.kernel.bus.emit({
        type: 'card.updated',
        ts: Date.now(),
        data: {
          cardId: row.id,
          id: row.id,
          kind: row.kind,
          status: row.status,
          error: row.error,
          tenantId: row.tenantId,
          codingSessionId: row.codingSessionId,
        },
      });
    }
    return row ? toView(row) : undefined;
  }

  cancelWaiters(tenantId: string, codingSessionId: string, reason = '编码会话已关闭'): void {
    for (const [id, waiter] of [...this.pending]) {
      if (waiter.tenantId !== tenantId || waiter.codingSessionId !== codingSessionId) continue;
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      const changed = this.store.cards.settle(id, 'cancelled', undefined, reason);
      const row = this.store.cards.get(id);
      if (changed && row) this.hooks.emitResolved(row);
      waiter.resolve({ cardId: id, tenantId, approved: false, status: 'cancelled' });
    }
  }
}
