import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AutomationDeliveryProposal, AutomationDeliveryReceipt, AutomationDeliveryState } from './types';
import { normalizeDeliveryPolicy } from './types';

function parseProposal(raw: unknown): AutomationDeliveryProposal | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const value = JSON.parse(raw) as { intent?: unknown; reason?: unknown };
    if (value.intent !== 'quiet' && value.intent !== 'report') return undefined;
    return { intent: value.intent, ...(typeof value.reason === 'string' ? { reason: value.reason } : {}) };
  } catch {
    return undefined;
  }
}

function parseReceipt(row: Record<string, unknown>): AutomationDeliveryReceipt {
  let decisionUsage: unknown;
  if (typeof row.decision_usage_json === 'string') {
    try {
      decisionUsage = JSON.parse(row.decision_usage_json);
    } catch {
      decisionUsage = undefined;
    }
  }
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    automationId: String(row.automation_id),
    occurrenceId: String(row.occurrence_id),
    runId: String(row.run_id),
    generation: Number(row.generation),
    policy: String(row.policy),
    state: row.state as AutomationDeliveryState,
    reason: row.reason ? String(row.reason) : undefined,
    decidedBy: row.decided_by as AutomationDeliveryReceipt['decidedBy'],
    proposal: parseProposal(row.proposal_json),
    decisionUsage,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    readAt: row.read_at === null || row.read_at === undefined ? undefined : Number(row.read_at),
  };
}

export class AutomationDeliveryRepository {
  constructor(private readonly db: Database.Database) {}

  setPolicy(automationId: string, tenantId: string, policy: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO automation_delivery_policies_v1 (automation_id, tenant_id, policy, updated_at)
         VALUES (?,?,?,?)
         ON CONFLICT(automation_id) DO UPDATE SET policy=excluded.policy, updated_at=excluded.updated_at`,
      )
      .run(automationId, tenantId, normalizeDeliveryPolicy(policy), now);
  }

  saveProposal(input: {
    runId: string;
    generation: number;
    tenantId: string;
    automationId: string;
    occurrenceId: string;
    intent: 'quiet' | 'report';
    reason?: string;
    now: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO automation_delivery_proposals_v1
         (run_id,generation,tenant_id,automation_id,occurrence_id,intent,reason,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(run_id,generation) DO UPDATE SET
           tenant_id=excluded.tenant_id, automation_id=excluded.automation_id, occurrence_id=excluded.occurrence_id,
           intent=excluded.intent, reason=excluded.reason, updated_at=excluded.updated_at`,
      )
      .run(
        input.runId,
        input.generation,
        input.tenantId,
        input.automationId,
        input.occurrenceId,
        input.intent,
        input.reason?.slice(0, 500) ?? null,
        input.now,
        input.now,
      );
  }

  proposal(runId: string, generation: number): AutomationDeliveryProposal | undefined {
    const row = this.db
      .prepare('SELECT intent,reason FROM automation_delivery_proposals_v1 WHERE run_id=? AND generation=?')
      .get(runId, generation) as { intent?: string; reason?: string | null } | undefined;
    if (!row || (row.intent !== 'quiet' && row.intent !== 'report')) return undefined;
    return { intent: row.intent, ...(row.reason ? { reason: row.reason } : {}) };
  }

  receipt(occurrenceId: string, runId: string, generation: number): AutomationDeliveryReceipt | undefined {
    const row = this.db
      .prepare('SELECT * FROM automation_delivery_receipts_v1 WHERE occurrence_id=? AND run_id=? AND generation=?')
      .get(occurrenceId, runId, generation) as Record<string, unknown> | undefined;
    return row ? parseReceipt(row) : undefined;
  }

  latest(occurrenceId: string): AutomationDeliveryReceipt | undefined {
    const row = this.db
      .prepare('SELECT * FROM automation_delivery_receipts_v1 WHERE occurrence_id=? ORDER BY generation DESC, updated_at DESC LIMIT 1')
      .get(occurrenceId) as Record<string, unknown> | undefined;
    return row ? parseReceipt(row) : undefined;
  }

  upsert(input: {
    tenantId: string;
    automationId: string;
    occurrenceId: string;
    runId: string;
    generation: number;
    policy: string;
    state: AutomationDeliveryState;
    reason?: string;
    decidedBy: AutomationDeliveryReceipt['decidedBy'];
    proposal?: AutomationDeliveryProposal;
    now: number;
  }): AutomationDeliveryReceipt {
    const existing = this.receipt(input.occurrenceId, input.runId, input.generation);
    if (existing && existing.state !== 'pending') return existing;
    const values = [
      input.policy,
      input.state,
      input.reason ?? null,
      input.decidedBy,
      input.proposal ? JSON.stringify(input.proposal) : null,
      input.now,
    ] as const;
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO automation_delivery_receipts_v1
           (id,tenant_id,automation_id,occurrence_id,run_id,generation,policy,state,reason,decided_by,
            proposal_json,decision_usage_json,created_at,updated_at,read_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
        )
        .run(
          randomUUID(),
          input.tenantId,
          input.automationId,
          input.occurrenceId,
          input.runId,
          input.generation,
          values[0],
          values[1],
          values[2],
          values[3],
          values[4],
          null,
          input.now,
          values[5],
        );
    } else {
      this.db
        .prepare(
          `UPDATE automation_delivery_receipts_v1
           SET policy=?, state=?, reason=?, decided_by=?, proposal_json=?, updated_at=? WHERE id=? AND state='pending'`,
        )
        .run(values[0], values[1], values[2], values[3], values[4], values[5], existing.id);
    }
    return this.receipt(input.occurrenceId, input.runId, input.generation) ?? existing!;
  }

  list(tenantId: string, limit = 100): AutomationDeliveryReceipt[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM automation_delivery_receipts_v1 WHERE tenant_id=?
           ORDER BY created_at DESC, updated_at DESC, rowid DESC LIMIT ?`,
        )
        .all(tenantId, limit) as Record<string, unknown>[]
    ).map(parseReceipt);
  }

  unread(tenantId: string, limit = 20): AutomationDeliveryReceipt[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM automation_delivery_receipts_v1
           WHERE tenant_id=? AND read_at IS NULL AND state IN ('report','attention')
           ORDER BY CASE state WHEN 'attention' THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(tenantId, limit) as Record<string, unknown>[]
    ).map(parseReceipt);
  }

  markRead(tenantId: string, id: string, now: number): AutomationDeliveryReceipt | undefined {
    this.db
      .prepare('UPDATE automation_delivery_receipts_v1 SET read_at=COALESCE(read_at, ?), updated_at=? WHERE tenant_id=? AND id=?')
      .run(now, now, tenantId, id);
    const row = this.db.prepare('SELECT * FROM automation_delivery_receipts_v1 WHERE tenant_id=? AND id=?').get(tenantId, id) as
      | Record<string, unknown>
      | undefined;
    return row ? parseReceipt(row) : undefined;
  }
}
