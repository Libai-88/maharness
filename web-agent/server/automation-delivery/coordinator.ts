import type { Store } from '../db';
import type { RunService } from '../run-service';
import type { AutomationDefinition, AutomationOccurrence, AutomationOccurrenceState } from '../automations';
import { RUN_TERMINAL, type RunEvent, type RunRecord } from '../../kernel/run';
import type { ToolContext } from '../../kernel/types';
import { EvidenceService } from '../evidence/service';
import { evaluateGoal, type GoalClosure } from '../goals/closure';
import { decideDelivery } from './decision';
import { normalizeDeliveryPolicy, type AutomationDeliveryReceipt, type AutomationDeliveryView } from './types';

type Runs = Pick<RunService, 'get' | 'subscribe'>;

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** 旧版本曾把可恢复中断写成 failed；恢复事件据此把历史状态拉回运行态。 */
const LEGACY_INTERRUPTED_REASON = '服务重启，任务由用户恢复';

function occurrenceState(status: RunRecord['status']): AutomationOccurrenceState {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed') return 'failed';
  return 'running';
}

function isAuditTerminal(occurrence: AutomationOccurrence): boolean {
  return (
    occurrence.state === 'completed' ||
    occurrence.state === 'cancelled' ||
    occurrence.state === 'skipped' ||
    (occurrence.state === 'failed' && occurrence.reason !== LEGACY_INTERRUPTED_REASON)
  );
}

function runReason(run: RunRecord): string | undefined {
  if (run.status === 'failed') return run.error ?? run.problem?.hint;
  return undefined;
}

/** 管理自动化投递的代次判定、订阅、收据与工具提议；AutomationService 只做装配。 */
export class AutomationDeliveryCoordinator {
  private readonly watches = new Map<string, () => void>();
  private readonly evidence: EvidenceService;

  constructor(
    private readonly store: Store,
    private readonly getRuns: () => Runs | undefined,
    private readonly now: () => number,
  ) {
    this.evidence = new EvidenceService(store.evidence, store.runs);
  }

  attach(): void {
    const runs = this.getRuns();
    if (!runs) return;
    for (const occurrence of this.store.automations.runningOccurrences()) {
      let run: RunRecord | undefined;
      try {
        run = occurrence.runId ? runs.get(occurrence.runId, occurrence.tenantId) : undefined;
      } catch {
        run = undefined;
      }
      if (!run) {
        this.store.automations.finishOccurrence(occurrence.id, 'failed', undefined, '关联任务不存在', this.now());
        continue;
      }
      const synced = this.syncOccurrence(occurrence, run) ?? occurrence;
      if (!RUN_TERMINAL.has(run.status) || run.status === 'interrupted') this.watch(synced);
      if (!RUN_TERMINAL.has(run.status) && run.status !== 'waiting_approval') continue;
      this.finalize(synced, run, this.now());
    }
  }

  start(item: AutomationDefinition, occurrence: AutomationOccurrence, run: RunRecord): void {
    this.pending(item, occurrence, run, this.now());
    this.watch(occurrence);
  }

  /** RunRecord 是当前状态的唯一依据；已落库的真实终态不再被后续事件改写。 */
  syncOccurrence(occurrence: AutomationOccurrence, run: RunRecord, now = this.now()): AutomationOccurrence | undefined {
    if (isAuditTerminal(occurrence)) return undefined;
    const state = occurrenceState(run.status);
    const reason = runReason(run);
    if (occurrence.state === state && occurrence.reason === reason && occurrence.runId === run.id) return undefined;
    this.store.automations.finishOccurrence(occurrence.id, state, run.id, reason, now);
    return { ...occurrence, state, reason, runId: run.id, updatedAt: now };
  }

  reconcile(occurrence: AutomationOccurrence, run: RunRecord): AutomationDeliveryReceipt | undefined {
    const synced = this.syncOccurrence(occurrence, run) ?? occurrence;
    const latest = this.store.automations.delivery.latest(synced.id);
    if (!latest) return undefined;
    if (RUN_TERMINAL.has(run.status) || run.status === 'waiting_approval') return this.finalize(synced, run, this.now());
    return latest;
  }

  deliveries(tenantId: string, opts: { unreadOnly?: boolean; limit?: number } = {}): AutomationDeliveryView[] {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 30));
    const receipts = opts.unreadOnly
      ? this.store.automations.delivery.unread(tenantId, limit)
      : this.store.automations.delivery.list(tenantId, limit);
    return receipts.map((receipt) => this.view(receipt));
  }

  markDeliveryRead(tenantId: string, id: string): AutomationDeliveryView {
    const receipt = this.store.automations.delivery.markRead(tenantId, id, this.now());
    if (!receipt) throw codedError('AUTOMATION_DELIVERY_NOT_FOUND', '投递记录不存在');
    return this.view(receipt);
  }

  recordDeliveryProposal(args: Record<string, unknown>, ctx: ToolContext): { recorded: true; intent: 'quiet' | 'report'; note: string } {
    const intent = args.intent;
    if (intent !== 'quiet' && intent !== 'report') {
      throw codedError('INVALID_DELIVERY_PROPOSAL', 'intent 需为 quiet 或 report');
    }
    const tenantId = ctx.tenantId ?? 'default';
    const runId = ctx.runId;
    if (!runId) throw codedError('DELIVERY_PROPOSAL_NOT_ALLOWED', '只能在自动化运行中提交投递提议');
    const run = this.store.runs.get(runId, tenantId);
    if (run?.origin?.kind !== 'automation') {
      throw codedError('DELIVERY_PROPOSAL_NOT_ALLOWED', '只能在自动化运行中提交投递提议');
    }
    const occurrence = this.store.automations.getOccurrence(tenantId, run.origin.occurrenceId);
    if (!occurrence || occurrence.runId !== runId) {
      throw codedError('DELIVERY_PROPOSAL_NOT_ALLOWED', '本次自动化运行记录不匹配');
    }
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : undefined;
    this.store.automations.delivery.saveProposal({
      runId,
      generation: this.generation(runId),
      tenantId,
      automationId: run.origin.automationId,
      occurrenceId: occurrence.id,
      intent,
      ...(reason ? { reason } : {}),
      now: this.now(),
    });
    return {
      recorded: true,
      intent,
      note: '已记录投递提议；最终是否静默由宿主规则判定，失败、中断、待审批、验收失败、交付证据风险与未知状态不会被静默隐藏。',
    };
  }

  private watch(occurrence: AutomationOccurrence): void {
    const runId = occurrence.runId;
    const runs = this.getRuns();
    if (!runId || !runs || this.watches.has(runId)) return;
    const stop = runs.subscribe(runId, (event) => this.handleEvent(occurrence, runId, event));
    this.watches.set(runId, stop);
  }

  private handleEvent(occurrence: AutomationOccurrence, runId: string, event: RunEvent): void {
    const current = this.getRuns()?.get(runId, occurrence.tenantId);
    if (!current) return;
    const item = this.store.automations.get(occurrence.tenantId, occurrence.automationId);
    if (!item) return;
    const latest = this.store.automations.getOccurrence(occurrence.tenantId, occurrence.id) ?? occurrence;
    const now = this.now();
    const synced = this.syncOccurrence(latest, current, now) ?? latest;
    if (event.type === 'start') this.pending(item, synced, current, now);
    if (current.status === 'waiting_approval') {
      this.attention(item, synced, current, '等待用户审批或补充信息', now);
      return;
    }
    if (!RUN_TERMINAL.has(current.status)) return;
    this.finalize(synced, current, now);
    if (current.status !== 'interrupted') {
      this.watches.get(runId)?.();
      this.watches.delete(runId);
    }
  }

  private attention(
    item: AutomationDefinition,
    occurrence: AutomationOccurrence,
    run: RunRecord,
    reason: string,
    now: number,
  ): AutomationDeliveryReceipt {
    return this.store.automations.delivery.upsert({
      tenantId: item.tenantId,
      automationId: item.id,
      occurrenceId: occurrence.id,
      runId: run.id,
      generation: this.generation(run.id),
      policy: normalizeDeliveryPolicy(item.deliveryPolicy),
      state: 'attention',
      reason,
      decidedBy: 'rule',
      now,
    });
  }

  private pending(item: AutomationDefinition, occurrence: AutomationOccurrence, run: RunRecord, now: number): void {
    this.store.automations.delivery.upsert({
      tenantId: item.tenantId,
      automationId: item.id,
      occurrenceId: occurrence.id,
      runId: run.id,
      generation: this.generation(run.id),
      policy: normalizeDeliveryPolicy(item.deliveryPolicy),
      state: 'pending',
      decidedBy: 'rule',
      now,
    });
  }

  private finalize(occurrence: AutomationOccurrence, run: RunRecord, now: number): AutomationDeliveryReceipt | undefined {
    const item = this.store.automations.get(occurrence.tenantId, occurrence.automationId);
    if (!item) return undefined;
    const policy = normalizeDeliveryPolicy(item.deliveryPolicy);
    const generation = this.generation(run.id);
    if (run.status === 'waiting_approval') {
      return this.attention(item, occurrence, run, '等待用户审批或补充信息', now);
    }
    if (!RUN_TERMINAL.has(run.status)) return this.store.automations.delivery.latest(occurrence.id);
    const proposal = this.store.automations.delivery.proposal(run.id, generation);
    const evidence = this.evidenceSignal(run);
    const decision = decideDelivery(run, policy, proposal, evidence, this.goalSignal(run, evidence));
    return this.store.automations.delivery.upsert({
      tenantId: item.tenantId,
      automationId: item.id,
      occurrenceId: occurrence.id,
      runId: run.id,
      generation,
      policy,
      state: decision.state,
      reason: decision.reason,
      decidedBy: decision.decidedBy,
      ...(decision.proposal ? { proposal: decision.proposal } : {}),
      now,
    });
  }

  private generation(runId: string): number {
    return Math.max(1, this.store.runs.events(runId).filter((event) => event.type === 'start').length);
  }

  private evidenceSignal(run: RunRecord) {
    try {
      return this.evidence.forRun(run.tenantId, run);
    } catch {
      return undefined;
    }
  }

  private goalSignal(run: RunRecord, evidence: ReturnType<EvidenceService['forRun']> | undefined): GoalClosure | undefined {
    try {
      return evaluateGoal(this.store, run, evidence ? { evidence } : {});
    } catch {
      return undefined;
    }
  }

  private view(receipt: AutomationDeliveryReceipt): AutomationDeliveryView {
    const item = this.store.automations.get(receipt.tenantId, receipt.automationId);
    let run: RunRecord | undefined;
    try {
      run = this.getRuns()?.get(receipt.runId, receipt.tenantId) ?? this.store.runs.get(receipt.runId, receipt.tenantId);
    } catch {
      run = undefined;
    }
    const answer = run?.answer?.replace(/\s+/g, ' ').trim();
    return {
      ...receipt,
      automationName: item?.name ?? '已删除的自动化',
      ...(run?.sessionId ? { sessionId: run.sessionId } : {}),
      ...(answer ? { answerPreview: answer.slice(0, 240) } : {}),
      unread: !receipt.readAt && (receipt.state === 'report' || receipt.state === 'attention'),
    };
  }
}
