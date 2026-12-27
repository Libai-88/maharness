// server/cards/cards-service.ts —— 通用卡片宿主服务：DB 同步、事件总线、密钥保管库与审批卡。
// 核心 CardBoard 负责 question/secret 的等待语义；审批卡（CodingSession 动作）由 ApprovalCardRegistry 持有等待者。
import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { CardRow, CardStatus } from '../store/cards-repo';
import { getCardRuntime, type RuntimePendingCard } from '../http/chat-service';
import { auditSecurityAction } from '../http/audit-actions';
import { SecretVault, VaultUnavailableError, type VaultEntryView } from './secret-vault';
import { cardTokens } from './card-tokens';
import { ApprovalCardRegistry, type ApprovalCardWaiter } from './approval-cards';
import {
  type ApprovalCardDecision,
  type CardActionBody,
  type CardActionResult,
  type CardView,
  type CreateApprovalCardInput,
  fail,
  mapCoreError,
  toView,
} from './cards-types';

export class CardsService {
  private readonly vault: SecretVault;
  private readonly offs: (() => void)[] = [];
  private readonly approvals: ApprovalCardRegistry;

  constructor(
    private readonly kernel: Kernel,
    private readonly store: Store,
    vault?: SecretVault,
  ) {
    this.vault = vault ?? new SecretVault(kernel.paths.data, kernel.secrets);
    this.approvals = new ApprovalCardRegistry(kernel, store, {
      expireRow: (row, reason) => this.expireRow(row, reason),
      emitRequested: (row) => this.emitCardRequested(row),
      emitResolved: (row) => this.emitCardResolved(row),
    });
    this.expireStaleOnStartup();
    this.offs.push(
      kernel.bus.on('chat.card.register', (event) => this.handleCoreRegister(event.data as RuntimePendingCard)),
      kernel.bus.on('chat.card.resolve', (event) => this.handleCoreResolve(event.data as CoreResolveEvent)),
    );
  }

  getVault(): SecretVault {
    return this.vault;
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.approvals.cancelAll();
  }

  private expireStaleOnStartup(): void {
    const changed = this.store.cards.expireAllPending('卡片已失效（服务已重启，请重新发起）');
    if (changed) console.log(`[cards] 重启清理 ${changed} 条未决卡片`);
  }

  private handleCoreRegister(card: RuntimePendingCard): void {
    if (!card?.id) return;
    const row = this.store.cards.insert({
      id: card.id,
      tenantId: card.tenantId || 'default',
      kind: card.kind,
      status: 'pending',
      title: card.title,
      ...(card.body ? { body: card.body } : {}),
      payload: card.payload ?? {},
      ...(card.sessionId ? { sessionId: card.sessionId } : {}),
      ...(card.runId ? { runId: card.runId } : {}),
      ...(card.codingSessionId ? { codingSessionId: card.codingSessionId } : {}),
      createdAt: card.createdAt,
      expiresAt: card.expiresAt,
    });
    this.emitCardRequested(row);
  }

  private handleCoreResolve(event: CoreResolveEvent): void {
    const row = this.store.cards.get(event.id);
    if (!row || row.status !== 'pending') return;
    const changed = this.store.cards.settle(event.id, event.status, event.result, event.error);
    if (!changed) return;
    this.emitCardResolved(this.store.cards.get(event.id) ?? row);
  }

  private emitCardRequested(row: CardRow): void {
    this.kernel.bus.emit({
      type: 'card.requested',
      ts: Date.now(),
      data: {
        cardId: row.id,
        id: row.id,
        kind: row.kind,
        status: row.status,
        title: row.title,
        ...(row.body ? { body: row.body } : {}),
        payload: row.payload,
        tenantId: row.tenantId,
        ...(row.sessionId ? { sessionId: row.sessionId } : {}),
        ...(row.codingSessionId ? { codingSessionId: row.codingSessionId } : {}),
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      },
    });
  }

  private emitCardResolved(row: CardRow): void {
    this.kernel.bus.emit({
      type: 'card.resolved',
      ts: Date.now(),
      data: {
        cardId: row.id,
        id: row.id,
        kind: row.kind,
        status: row.status,
        ...(row.result ? { result: row.result } : {}),
        ...(row.error ? { error: row.error } : {}),
        tenantId: row.tenantId,
        ...(row.sessionId ? { sessionId: row.sessionId } : {}),
        ...(row.codingSessionId ? { codingSessionId: row.codingSessionId } : {}),
      },
    });
  }

  private livePending(id: string): boolean {
    if (this.approvals.has(id)) return true;
    return Boolean(getCardRuntime(this.kernel)?.getPendingCard?.(id));
  }

  private reconcilePendingRow(row: CardRow): CardRow {
    if (row.status !== 'pending') return row;
    if (row.expiresAt <= Date.now()) return this.expireRow(row, '卡片已超时过期');
    if (!this.livePending(row.id)) return this.expireRow(row, '卡片已失效（等待方已不存在）');
    return row;
  }

  private expireRow(row: CardRow, reason: string): CardRow {
    const waiter = this.approvals.take(row.id);
    const changed = this.store.cards.settle(row.id, 'expired', undefined, reason);
    const fresh = this.store.cards.get(row.id) ?? { ...row, status: 'expired', error: reason, resolvedAt: Date.now() };
    if (changed) {
      this.emitCardResolved(fresh);
      this.resolveExpired(waiter, row.tenantId, row.id);
    }
    return fresh;
  }

  private resolveExpired(waiter: ApprovalCardWaiter | undefined, tenantId: string, cardId: string): void {
    waiter?.resolve({ cardId, tenantId, approved: false, status: 'expired' });
  }

  private viewOf(row: CardRow, withToken = false): CardView {
    const reconciled = this.reconcilePendingRow(row);
    if (reconciled.status !== 'pending') return toView(reconciled);
    return toView(reconciled, withToken ? cardTokens.issue(reconciled.id, reconciled.sessionId, reconciled.expiresAt) : undefined);
  }

  list(
    tenantId: string,
    filter: { sessionId?: string; codingSessionId?: string; kind?: CardRow['kind']; statuses?: CardStatus[]; limit?: number } = {},
  ): CardView[] {
    const rows = this.store.cards.list({ tenantId, ...filter });
    const views = rows.map((row) => this.viewOf(row, true));
    cardTokens.prune(new Set(this.store.cards.list({ tenantId, statuses: ['pending'], limit: 200 }).map((row) => row.id)));
    return views;
  }

  get(tenantId: string, id: string): CardView | undefined {
    const row = this.store.cards.get(id);
    if (!row || row.tenantId !== tenantId) return undefined;
    return this.viewOf(row, true);
  }

  issueToken(id: string): string | undefined {
    const row = this.store.cards.get(id);
    if (!row || row.status !== 'pending' || row.expiresAt <= Date.now() || !this.livePending(id)) return undefined;
    return cardTokens.issue(id, row.sessionId, row.expiresAt);
  }

  createSecretRequest(
    tenantId: string,
    input: { title?: string; description?: string; secretRef?: string; sessionId?: string; codingSessionId?: string },
  ): CardActionResult {
    const chat = getCardRuntime(this.kernel);
    if (!chat?.createSecretCard) return fail(503, 'CHAT_UNAVAILABLE', '对话服务尚未就绪');
    const created = chat.createSecretCard({
      title: String(input.title ?? ''),
      description: input.description,
      secretRef: String(input.secretRef ?? ''),
      owner: {
        tenantId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.codingSessionId ? { codingSessionId: input.codingSessionId } : {}),
      },
    });
    if ('error' in created) return fail(400, 'CARD_INVALID_INPUT', created.error);
    const row = this.store.cards.get(created.id);
    if (!row) return fail(500, 'CARD_NOT_PERSISTED', '卡片未能持久化');
    return { status: 200, body: { ok: true, card: this.viewOf(row, true) } };
  }

  respond(tenantId: string, id: string, body: CardActionBody): CardActionResult {
    const row = this.store.cards.get(id);
    if (!row || row.tenantId !== tenantId) return fail(404, 'CARD_NOT_FOUND', '卡片不存在或不属于当前租户');
    const key =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim() ? body.idempotencyKey.trim().slice(0, 120) : undefined;
    if (row.status !== 'pending') return this.settledResponse(row, key);
    const fresh = this.reconcilePendingRow(row);
    if (fresh.status !== 'pending') return this.settledResponse(fresh, key);
    if (body.action === 'cancel' || body.cancel === true) return this.cancelCard(row, key, body.reason);
    if (row.kind === 'question') return this.respondQuestion(row, body, key);
    if (row.kind === 'secret') return this.respondSecret(row, body, key);
    if (row.kind === 'approval') return this.approvals.respond(row, body, key);
    return fail(400, 'CARD_KIND_UNSUPPORTED', '不支持的卡片类型');
  }

  private settledResponse(row: CardRow, key: string | undefined): CardActionResult {
    if (key && row.idempotencyKey === key) {
      return { status: 200, body: { ok: true, duplicate: true, card: toView(row) } };
    }
    if (row.status === 'expired') return fail(410, 'CARD_EXPIRED', row.error ?? '卡片已超时过期');
    if (row.status === 'cancelled') return fail(409, 'CARD_CANCELLED', row.error ?? '卡片已取消');
    return fail(409, 'CARD_ALREADY_ANSWERED', '该卡片已由首答确定，不能再次修改');
  }

  private respondQuestion(row: CardRow, body: CardActionBody, key?: string): CardActionResult {
    const chat = getCardRuntime(this.kernel);
    if (!chat?.respondQuestionCard) return fail(503, 'CHAT_UNAVAILABLE', '对话服务尚未就绪');
    const answer = {
      ...(typeof body.answer?.optionId === 'string'
        ? { optionId: body.answer.optionId }
        : typeof body.optionId === 'string'
          ? { optionId: body.optionId }
          : {}),
      ...(typeof body.answer?.text === 'string' ? { text: body.answer.text } : typeof body.text === 'string' ? { text: body.text } : {}),
    };
    const response = chat.respondQuestionCard(row.id, answer, { tenantId: row.tenantId, idempotencyKey: key });
    if (!response.ok) {
      if (response.code === 'CARD_ALREADY_ANSWERED' && response.status === 'answered') {
        return fail(409, 'CARD_ALREADY_ANSWERED', response.error ?? '该卡片已由首答确定，不能再次修改');
      }
      return mapCoreError(response);
    }
    return this.afterCoreSuccess(row.id, key, response.duplicate);
  }

  private cancelCard(row: CardRow, key?: string, reason?: string): CardActionResult {
    if (row.kind === 'approval') {
      return this.approvals.respond(row, { approved: false, ...(reason ? { reason } : {}) }, key);
    }
    const chat = getCardRuntime(this.kernel);
    if (!chat?.cancelCard) return fail(503, 'CHAT_UNAVAILABLE', '对话服务尚未就绪');
    const response = chat.cancelCard(row.id, {
      tenantId: row.tenantId,
      reason: (reason || '用户关闭了卡片').slice(0, 200),
      idempotencyKey: key,
    });
    if (!response.ok) return mapCoreError(response);
    this.store.cards.recordIdempotencyKey(row.id, key);
    let fresh = this.store.cards.get(row.id) ?? row;
    if (fresh.status === 'pending') {
      this.store.cards.settle(row.id, 'cancelled', undefined, reason || '用户关闭了卡片', key);
      fresh = this.store.cards.get(row.id) ?? fresh;
      this.emitCardResolved(fresh);
    }
    return { status: 200, body: { ok: true, ...(response.duplicate ? { duplicate: true } : {}), card: toView(fresh) } };
  }

  private respondSecret(row: CardRow, body: CardActionBody, key?: string): CardActionResult {
    const value = typeof body.value === 'string' ? body.value : '';
    if (!value.trim()) return fail(400, 'CARD_INVALID_ANSWER', '密钥不能为空');
    const chat = getCardRuntime(this.kernel);
    if (!chat?.submitSecretCard || !chat.getPendingCard) return fail(503, 'CHAT_UNAVAILABLE', '对话服务尚未就绪');
    const pending = chat.getPendingCard(row.id);
    if (!pending) return fail(410, 'CARD_EXPIRED', '密钥卡片已失效，请重新发起');
    const secretRef = typeof pending.payload?.secretRef === 'string' ? pending.payload.secretRef : undefined;
    if (!secretRef || pending.kind !== 'secret') return fail(400, 'CARD_INVALID_INPUT', '密钥卡片缺少有效引用');
    if (pending.tenantId !== row.tenantId) return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    if (pending.expiresAt <= Date.now()) return fail(410, 'CARD_EXPIRED', '密钥卡片已超时过期');
    let stored: VaultEntryView;
    try {
      stored = this.vault.set(row.tenantId, secretRef, value);
    } catch (error) {
      if (error instanceof VaultUnavailableError) return fail(503, error.code, error.message);
      return fail(500, 'SECRET_VAULT_WRITE_FAILED', error instanceof Error ? error.message : '密钥保存失败');
    }
    auditSecurityAction(this.store, {
      subject: 'card-token',
      capability: 'secret.store',
      object: `vault:${secretRef}`,
      reason: `${stored.masked} · v${stored.version}`,
    });
    const response = chat.submitSecretCard(
      row.id,
      { secretRef: stored.ref, masked: stored.masked },
      { tenantId: row.tenantId, idempotencyKey: key },
    );
    if (!response.ok) return mapCoreError(response);
    return this.afterCoreSuccess(row.id, key, response.duplicate);
  }

  private afterCoreSuccess(id: string, key: string | undefined, duplicate?: boolean): CardActionResult {
    let row = this.store.cards.get(id);
    if (!row) return fail(500, 'CARD_NOT_FOUND', '卡片状态丢失');
    if (row.status === 'pending') {
      const outcome = this.coreOutcomeFor(row);
      this.store.cards.settle(id, outcome.status, outcome.result, outcome.error, key);
      row = this.store.cards.get(id) ?? row;
      this.emitCardResolved(row);
    }
    this.store.cards.recordIdempotencyKey(id, key);
    const latest = this.store.cards.get(id) ?? row;
    return { status: 200, body: { ok: true, ...(duplicate ? { duplicate: true } : {}), card: toView(latest) } };
  }

  private coreOutcomeFor(row: CardRow): { status: CardStatus; result?: Record<string, unknown>; error?: string } {
    return row.kind === 'secret' ? { status: 'submitted', result: { secretRef: row.payload?.secretRef } } : { status: 'answered' };
  }

  createApprovalCard(input: CreateApprovalCardInput): { cardId: string; decision: Promise<ApprovalCardDecision> } {
    return this.approvals.create(input);
  }

  finalizeApprovalCard(
    cardId: string,
    status: 'executed' | 'failed',
    result?: Record<string, unknown>,
    error?: string,
  ): CardView | undefined {
    return this.approvals.finalize(cardId, status, result, error);
  }

  cancelApprovalWaiters(tenantId: string, codingSessionId: string, reason = '编码会话已关闭'): void {
    this.approvals.cancelWaiters(tenantId, codingSessionId, reason);
  }

  /** 工作台提醒：待答/过期卡片（不含密钥值，仅标题、状态与归属）。 */
  cardSummary(
    tenantId: string,
    now = Date.now(),
  ): {
    pending: number;
    expired: number;
    unanswered: number;
    items: {
      id: string;
      kind: string;
      status: string;
      title: string;
      sessionId?: string;
      codingSessionId?: string;
      createdAt: number;
      expiresAt: number;
    }[];
  } {
    void this.list(tenantId, { statuses: ['pending'], limit: 100 });
    const since = now - 7 * 24 * 60 * 60 * 1000;
    const rows = this.store.cards.list({ tenantId, statuses: ['pending', 'expired'], since, limit: 100 });
    const pending = rows.filter((row) => row.status === 'pending');
    const expired = rows.filter((row) => row.status === 'expired');
    const items = [...pending, ...expired]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 10)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        title: row.title,
        ...(row.sessionId ? { sessionId: row.sessionId } : {}),
        ...(row.codingSessionId ? { codingSessionId: row.codingSessionId } : {}),
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      }));
    return {
      pending: pending.length,
      expired: expired.length,
      unanswered: pending.length + expired.length,
      items,
    };
  }
}

interface CoreResolveEvent {
  id: string;
  kind: 'question' | 'secret';
  status: CardStatus;
  result?: Record<string, unknown>;
  error?: string;
  tenantId: string;
  sessionId?: string;
}
