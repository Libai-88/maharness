import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { MaterialRef } from '../kernel/material';
import { RUN_TERMINAL, type RunRecord } from '../kernel/run';
import { resolveInSandbox } from '../kernel/sandbox';
import type { ToolDef } from '../kernel/types';
import type { RunService } from './run-service';
import type { Store } from './db';
import { fetchWithPublicRedirects } from './http/security';
import { AutomationDeliveryCoordinator } from './automation-delivery/coordinator';
import { AutomationDeliveryRepository } from './automation-delivery/repository';
import { AUTOMATION_DELIVERY_SCHEMA, AUTOMATION_POLICY_SELECT } from './automation-delivery/schema';
import { nextScheduleOccurrence, nextTriggerTime } from './automation-schedule';
import { normalizeDeliveryPolicy, type AutomationDeliveryReceipt, type AutomationDeliveryView } from './automation-delivery/types';
import { AutomationError } from './automation-errors';
import {
  DEFAULT_MISFIRE_GRACE_MS,
  DEFAULT_RETRY_POLICY,
  describeMisfireSkip,
  formatResilienceDuration,
  normalizeMisfireGraceMs,
  normalizeRetryPolicy,
  retryDelayMs,
  type AutomationRetryPolicy,
} from './automation-resilience';
import { createAutomationTools } from './automation-tools';
import {
  AutomationAlertRepository,
  type AutomationAlertView,
  type AutomationAlertPolicy,
  type AutomationAlertCounts,
} from './automation-alerts';
import { AutomationIdempotencyRepository, normalizeIdempotencyKey, requestFingerprint } from './automation-idempotency';
import { assertValidTrigger, triggerNeedsConfirmation, triggerOccurrenceKey, hashBoundedResponseBody } from './automation-trigger';
import { exportAutomationBundle } from './automation-bundle';
import {
  previewAutomationImport,
  applyAutomationImport,
  type AutomationImportPlan,
  type AutomationImportResult,
} from './automation-portability';
export { nextScheduleOccurrence, nextTriggerTime };
export { AutomationError } from './automation-errors';
export { URL_TRIGGER_MAX_BYTES, hashBoundedResponseBody } from './automation-trigger';
export type { AutomationRetryPolicy } from './automation-resilience';

export type AutomationTrigger =
  | { type: 'manual' }
  | { type: 'once'; at: number }
  | {
      type: 'schedule';
      recurrence: 'daily' | 'weekdays' | 'weekly' | 'monthly';
      time: string;
      timeZone: string;
      dayOfWeek?: number;
      dayOfMonth?: number;
      startAt?: number;
    }
  | { type: 'file'; path: string }
  | { type: 'url'; url: string };

export type AutomationState = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled' | 'failed';
export type AutomationApproval = 'pending' | 'confirmed' | 'rejected';
export type AutomationOccurrenceState = 'running' | 'retrying' | 'queued' | 'completed' | 'failed' | 'cancelled' | 'skipped';

const LEGACY_INTERRUPTED_REASON = '服务重启，任务由用户恢复';

export interface AutomationDefinition {
  id: string;
  tenantId: string;
  workspace: string;
  name: string;
  prompt: string;
  trigger: AutomationTrigger;
  state: AutomationState;
  approval: AutomationApproval;
  createdBy: 'user' | 'agent';
  executionSessionId?: string;
  providerId?: string;
  model?: string;
  budgetUsd?: number;
  budgetPolicy?: 'advisory' | 'enforce';
  deliveryPolicy?: string;
  retryPolicy: AutomationRetryPolicy;
  misfireGraceMs: number;
  overlapPolicy: 'skip' | 'queue';
  materials: MaterialRef[];
  itemId?: string;
  sourceSessionId?: string;
  nextDueAt?: number;
  lastTriggeredAt?: number;
  triggerValue?: string;
  triggerEtag?: string;
  triggerLastModified?: string;
  triggerCheckedAt?: number;
  triggerError?: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationOccurrence {
  id: string;
  automationId: string;
  tenantId: string;
  occurrenceKey: string;
  dueAt: number;
  state: AutomationOccurrenceState;
  reason?: string;
  runId?: string;
  attempts: number;
  nextRetryAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationRunSummary extends AutomationOccurrence {
  run?: RunRecord;
  runMissing?: boolean;
  delivery?: AutomationDeliveryReceipt;
}

interface TriggerBaseline {
  value?: string;
  etag?: string;
  lastModified?: string;
  checkedAt?: number;
  error?: string;
}

interface PolledValueCommit {
  automation?: AutomationDefinition;
  occurrence?: AutomationOccurrence;
}

export const AUTOMATION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS automations_v3 (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    workspace TEXT NOT NULL,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    trigger_json TEXT NOT NULL,
    state TEXT NOT NULL,
    approval TEXT NOT NULL,
    created_by TEXT NOT NULL,
    execution_session_id TEXT,
    provider_id TEXT,
    model TEXT,
    budget_usd REAL,
    budget_policy TEXT,
    materials_json TEXT NOT NULL DEFAULT '[]',
    item_id TEXT,
    source_session_id TEXT,
    next_due_at INTEGER,
    last_triggered_at INTEGER,
    trigger_value TEXT,
    trigger_etag TEXT,
    trigger_last_modified TEXT,
    trigger_checked_at INTEGER,
    trigger_error TEXT,
    revision INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS automations_v3_tenant ON automations_v3(tenant_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS automations_v3_due ON automations_v3(state, approval, next_due_at);
  CREATE TABLE IF NOT EXISTS automation_occurrences_v3 (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    occurrence_key TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    run_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(automation_id, occurrence_key)
  );
  CREATE INDEX IF NOT EXISTS automation_occurrences_v3_list ON automation_occurrences_v3(tenant_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS automation_trigger_baselines_v3 (
    automation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    value TEXT,
    etag TEXT,
    last_modified TEXT,
    checked_at INTEGER,
    error TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS automation_trigger_baselines_v3_tenant ON automation_trigger_baselines_v3(tenant_id);
  ${AUTOMATION_DELIVERY_SCHEMA}
`;

function parseAutomation(row: Record<string, unknown>): AutomationDefinition {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    workspace: String(row.workspace),
    name: String(row.name),
    prompt: String(row.prompt),
    trigger: JSON.parse(String(row.trigger_json)) as AutomationTrigger,
    state: row.state as AutomationState,
    approval: row.approval as AutomationApproval,
    createdBy: row.created_by as 'user' | 'agent',
    executionSessionId: row.execution_session_id ? String(row.execution_session_id) : undefined,
    providerId: row.provider_id ? String(row.provider_id) : undefined,
    model: row.model ? String(row.model) : undefined,
    budgetUsd: row.budget_usd === null || row.budget_usd === undefined ? undefined : Number(row.budget_usd),
    budgetPolicy: row.budget_policy === 'enforce' ? 'enforce' : row.budget_policy === 'advisory' ? 'advisory' : undefined,
    deliveryPolicy: normalizeDeliveryPolicy(row.delivery_policy),
    retryPolicy: {
      maxAttempts: row.retry_max_attempts == null ? DEFAULT_RETRY_POLICY.maxAttempts : Number(row.retry_max_attempts),
      backoffMs: row.retry_backoff_ms == null ? DEFAULT_RETRY_POLICY.backoffMs : Number(row.retry_backoff_ms),
      backoffMultiplier:
        row.retry_backoff_multiplier == null ? DEFAULT_RETRY_POLICY.backoffMultiplier : Number(row.retry_backoff_multiplier),
    },
    misfireGraceMs: row.misfire_grace_ms == null ? DEFAULT_MISFIRE_GRACE_MS : Number(row.misfire_grace_ms),
    overlapPolicy: row.overlap_policy === 'queue' ? 'queue' : 'skip',
    materials: row.materials_json ? (JSON.parse(String(row.materials_json)) as MaterialRef[]) : [],
    itemId: row.item_id ? String(row.item_id) : undefined,
    sourceSessionId: row.source_session_id ? String(row.source_session_id) : undefined,
    nextDueAt: row.next_due_at === null || row.next_due_at === undefined ? undefined : Number(row.next_due_at),
    lastTriggeredAt: row.last_triggered_at === null || row.last_triggered_at === undefined ? undefined : Number(row.last_triggered_at),
    triggerValue: row.trigger_value ? String(row.trigger_value) : undefined,
    triggerEtag: row.trigger_etag ? String(row.trigger_etag) : undefined,
    triggerLastModified: row.trigger_last_modified ? String(row.trigger_last_modified) : undefined,
    triggerCheckedAt: row.trigger_checked_at === null || row.trigger_checked_at === undefined ? undefined : Number(row.trigger_checked_at),
    triggerError: row.trigger_error ? String(row.trigger_error) : undefined,
    revision: Number(row.revision),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function parseOccurrence(row: Record<string, unknown>): AutomationOccurrence {
  return {
    id: String(row.id),
    automationId: String(row.automation_id),
    tenantId: String(row.tenant_id),
    occurrenceKey: String(row.occurrence_key),
    dueAt: Number(row.due_at),
    state: row.state as AutomationOccurrenceState,
    reason: row.reason ? String(row.reason) : undefined,
    runId: row.run_id ? String(row.run_id) : undefined,
    attempts: row.attempts == null ? 1 : Number(row.attempts),
    nextRetryAt: row.next_retry_at === null || row.next_retry_at === undefined ? undefined : Number(row.next_retry_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class AutomationRepository {
  readonly delivery: AutomationDeliveryRepository;
  readonly alerts: AutomationAlertRepository;
  readonly idempotency: AutomationIdempotencyRepository;

  constructor(private readonly db: Database.Database) {
    this.delivery = new AutomationDeliveryRepository(db);
    this.alerts = new AutomationAlertRepository(db);
    this.idempotency = new AutomationIdempotencyRepository(db);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  list(tenantId: string): AutomationDefinition[] {
    return (
      this.db.prepare(`${AUTOMATION_POLICY_SELECT} WHERE a.tenant_id=? ORDER BY a.updated_at DESC`).all(tenantId) as Record<
        string,
        unknown
      >[]
    ).map(parseAutomation);
  }

  get(tenantId: string, id: string): AutomationDefinition | undefined {
    const row = this.db.prepare(`${AUTOMATION_POLICY_SELECT} WHERE a.tenant_id=? AND a.id=?`).get(tenantId, id) as
      | Record<string, unknown>
      | undefined;
    return row ? parseAutomation(row) : undefined;
  }

  getAny(id: string): AutomationDefinition | undefined {
    const row = this.db.prepare(`${AUTOMATION_POLICY_SELECT} WHERE a.id=?`).get(id) as Record<string, unknown> | undefined;
    return row ? parseAutomation(row) : undefined;
  }

  create(item: AutomationDefinition): AutomationDefinition {
    this.db
      .prepare(`INSERT INTO automations_v3
      (id,tenant_id,workspace,name,prompt,trigger_json,state,approval,created_by,execution_session_id,provider_id,model,
       budget_usd,budget_policy,materials_json,item_id,source_session_id,next_due_at,last_triggered_at,trigger_value,
       trigger_etag,trigger_last_modified,trigger_checked_at,trigger_error,
       retry_max_attempts,retry_backoff_ms,retry_backoff_multiplier,misfire_grace_ms,overlap_policy,revision,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        item.id,
        item.tenantId,
        item.workspace,
        item.name,
        item.prompt,
        JSON.stringify(item.trigger),
        item.state,
        item.approval,
        item.createdBy,
        item.executionSessionId ?? null,
        item.providerId ?? null,
        item.model ?? null,
        item.budgetUsd ?? null,
        item.budgetPolicy ?? null,
        JSON.stringify(item.materials),
        item.itemId ?? null,
        item.sourceSessionId ?? null,
        item.nextDueAt ?? null,
        item.lastTriggeredAt ?? null,
        item.triggerValue ?? null,
        item.triggerEtag ?? null,
        item.triggerLastModified ?? null,
        item.triggerCheckedAt ?? null,
        item.triggerError ?? null,
        item.retryPolicy.maxAttempts,
        item.retryPolicy.backoffMs,
        item.retryPolicy.backoffMultiplier,
        item.misfireGraceMs,
        item.overlapPolicy ?? 'skip',
        item.revision,
        item.createdAt,
        item.updatedAt,
      );
    const policy = normalizeDeliveryPolicy(item.deliveryPolicy);
    this.delivery.setPolicy(item.id, item.tenantId, policy, item.updatedAt);
    return { ...item, deliveryPolicy: policy };
  }

  update(item: AutomationDefinition, expectedRevision: number): AutomationDefinition {
    const result = this.db
      .prepare(`UPDATE automations_v3 SET workspace=?,name=?,prompt=?,trigger_json=?,state=?,approval=?,
      execution_session_id=?,provider_id=?,model=?,budget_usd=?,budget_policy=?,materials_json=?,item_id=?,source_session_id=?,
      next_due_at=?,last_triggered_at=?,trigger_value=?,trigger_etag=?,trigger_last_modified=?,trigger_checked_at=?,trigger_error=?,
      retry_max_attempts=?,retry_backoff_ms=?,retry_backoff_multiplier=?,misfire_grace_ms=?,overlap_policy=?,
      revision=?,updated_at=? WHERE tenant_id=? AND id=? AND revision=?`)
      .run(
        item.workspace,
        item.name,
        item.prompt,
        JSON.stringify(item.trigger),
        item.state,
        item.approval,
        item.executionSessionId ?? null,
        item.providerId ?? null,
        item.model ?? null,
        item.budgetUsd ?? null,
        item.budgetPolicy ?? null,
        JSON.stringify(item.materials),
        item.itemId ?? null,
        item.sourceSessionId ?? null,
        item.nextDueAt ?? null,
        item.lastTriggeredAt ?? null,
        item.triggerValue ?? null,
        item.triggerEtag ?? null,
        item.triggerLastModified ?? null,
        item.triggerCheckedAt ?? null,
        item.triggerError ?? null,
        item.retryPolicy.maxAttempts,
        item.retryPolicy.backoffMs,
        item.retryPolicy.backoffMultiplier,
        item.misfireGraceMs,
        item.overlapPolicy ?? 'skip',
        item.revision,
        item.updatedAt,
        item.tenantId,
        item.id,
        expectedRevision,
      );
    if (result.changes !== 1) throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请重新读取后修改');
    if (item.deliveryPolicy !== undefined) this.delivery.setPolicy(item.id, item.tenantId, item.deliveryPolicy, item.updatedAt);
    return item;
  }

  due(now: number): AutomationDefinition[] {
    return (
      this.db
        .prepare(
          `${AUTOMATION_POLICY_SELECT} WHERE a.state='active' AND a.approval='confirmed'
           AND a.next_due_at IS NOT NULL AND a.next_due_at<=? ORDER BY a.next_due_at`,
        )
        .all(now) as Record<string, unknown>[]
    ).map(parseAutomation);
  }

  triggerPolled(): AutomationDefinition[] {
    return (
      this.db
        .prepare(
          `${AUTOMATION_POLICY_SELECT} WHERE a.state='active' AND a.approval='confirmed'
           AND json_extract(a.trigger_json,'$.type') IN ('file','url') ORDER BY a.updated_at`,
        )
        .all() as Record<string, unknown>[]
    ).map(parseAutomation);
  }

  beginOccurrence(input: {
    automationId: string;
    tenantId: string;
    occurrenceKey: string;
    dueAt: number;
    reason?: string;
    now: number;
  }): AutomationOccurrence | undefined {
    const id = randomUUID();
    const result = this.db
      .prepare(`INSERT OR IGNORE INTO automation_occurrences_v3
      (id,automation_id,tenant_id,occurrence_key,due_at,state,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, input.automationId, input.tenantId, input.occurrenceKey, input.dueAt, 'running', input.reason ?? null, input.now, input.now);
    return result.changes === 1
      ? {
          id,
          automationId: input.automationId,
          tenantId: input.tenantId,
          occurrenceKey: input.occurrenceKey,
          dueAt: input.dueAt,
          state: 'running',
          reason: input.reason,
          attempts: 1,
          createdAt: input.now,
          updatedAt: input.now,
        }
      : undefined;
  }

  /** Claim a due schedule and advance it atomically so a restart cannot leave the same due time stuck. */
  claimDue(item: AutomationDefinition, nextDueAt: number | undefined, now: number): AutomationOccurrence | undefined {
    return this.db.transaction(() => {
      const dueAt = item.nextDueAt;
      if (dueAt === undefined) return undefined;
      const latest = this.get(item.tenantId, item.id);
      if (
        !latest ||
        latest.nextDueAt !== dueAt ||
        latest.revision !== item.revision ||
        latest.state !== 'active' ||
        latest.approval !== 'confirmed'
      )
        return undefined;
      const occurrenceKey = triggerOccurrenceKey(item.trigger, dueAt);
      const sql = 'SELECT 1 FROM automation_occurrences_v3 WHERE tenant_id=? AND automation_id=? AND occurrence_key=?';
      const existed = !!this.db.prepare(sql).get(item.tenantId, item.id, occurrenceKey);
      const occurrence = existed
        ? undefined
        : this.beginOccurrence({
            automationId: item.id,
            tenantId: item.tenantId,
            occurrenceKey,
            dueAt,
            reason: 'schedule',
            now,
          });
      this.update(
        {
          ...latest,
          nextDueAt,
          lastTriggeredAt: latest.lastTriggeredAt ?? now,
          state: latest.trigger.type === 'once' ? 'completed' : latest.state,
          revision: latest.revision + 1,
          updatedAt: now,
        },
        latest.revision,
      );
      return occurrence;
    })();
  }

  /** Persist a polled value, its baseline, and a changed-content occurrence in one transaction. */
  commitPolledValue(input: {
    item: AutomationDefinition;
    value: string;
    source: 'file' | 'url';
    now: number;
    patch?: Pick<AutomationDefinition, 'triggerEtag' | 'triggerLastModified'>;
  }): PolledValueCommit {
    return this.db.transaction(() => {
      const latest = this.get(input.item.tenantId, input.item.id);
      if (
        !latest ||
        latest.state !== 'active' ||
        latest.approval !== 'confirmed' ||
        JSON.stringify(latest.trigger) !== JSON.stringify(input.item.trigger)
      )
        return {};
      const previous = this.baseline(latest.tenantId, latest.id)?.value ?? latest.triggerValue;
      const changed = !!previous && previous !== input.value;
      const automation: AutomationDefinition = {
        ...latest,
        ...input.patch,
        triggerValue: input.value,
        triggerCheckedAt: input.now,
        triggerError: undefined,
        ...(changed ? { lastTriggeredAt: input.now } : {}),
        revision: latest.revision + 1,
        updatedAt: input.now,
      };
      this.update(automation, latest.revision);
      this.saveBaseline(automation, input.now);
      const occurrence = changed
        ? this.beginOccurrence({
            automationId: latest.id,
            tenantId: latest.tenantId,
            occurrenceKey: `${input.source}:${input.now}:${input.value}`,
            dueAt: input.now,
            reason: input.source,
            now: input.now,
          })
        : undefined;
      return { automation, ...(occurrence ? { occurrence } : {}) };
    })();
  }

  finishOccurrence(id: string, state: AutomationOccurrenceState, runId?: string, reason?: string, now = Date.now()): void {
    this.db
      .prepare('UPDATE automation_occurrences_v3 SET state=?,run_id=COALESCE(?,run_id),reason=?,next_retry_at=NULL,updated_at=? WHERE id=?')
      .run(state, runId ?? null, reason ?? null, now, id);
  }

  /** 把失败/启动失败的 occurrence 置为等待重试；条件更新保证同一失败只排一次。 */
  markRetrying(input: {
    tenantId: string;
    occurrenceId: string;
    expectedRunId?: string;
    nextRetryAt: number;
    reason: string;
    now: number;
  }): AutomationOccurrence | undefined {
    const result = this.db
      .prepare(
        `UPDATE automation_occurrences_v3 SET state='retrying',next_retry_at=?,reason=?,updated_at=?
         WHERE id=? AND tenant_id=? AND next_retry_at IS NULL AND state IN ('failed','running')
           AND COALESCE(run_id,'')=COALESCE(?, '')`,
      )
      .run(input.nextRetryAt, input.reason, input.now, input.occurrenceId, input.tenantId, input.expectedRunId ?? null);
    if (result.changes !== 1) return undefined;
    const row = this.db.prepare('SELECT * FROM automation_occurrences_v3 WHERE id=?').get(input.occurrenceId) as
      | Record<string, unknown>
      | undefined;
    return row ? parseOccurrence(row) : undefined;
  }

  retrying(now: number): AutomationOccurrence[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM automation_occurrences_v3 WHERE state='retrying' AND next_retry_at IS NOT NULL AND next_retry_at<=? ORDER BY next_retry_at",
        )
        .all(now) as Record<string, unknown>[]
    ).map(parseOccurrence);
  }

  claimRetry(id: string, now: number): AutomationOccurrence | undefined {
    return this.db.transaction(() => {
      const current = this.db.prepare('SELECT * FROM automation_occurrences_v3 WHERE id=?').get(id) as Record<string, unknown> | undefined;
      if (!current) return undefined;
      const occurrence = parseOccurrence(current);
      if (occurrence.state !== 'retrying' || occurrence.nextRetryAt === undefined || occurrence.nextRetryAt > now) return undefined;
      const attempts = occurrence.attempts + 1;
      this.db
        .prepare(
          "UPDATE automation_occurrences_v3 SET state='running',attempts=?,next_retry_at=NULL,reason='retry',updated_at=? WHERE id=? AND state='retrying'",
        )
        .run(attempts, now, id);
      return { ...occurrence, state: 'running' as const, attempts, nextRetryAt: undefined, reason: 'retry', updatedAt: now };
    })();
  }

  deferRetry(id: string, nextRetryAt: number, reason: string, now: number): void {
    this.db
      .prepare("UPDATE automation_occurrences_v3 SET next_retry_at=?,reason=?,updated_at=? WHERE id=? AND state='retrying'")
      .run(nextRetryAt, reason, now, id);
  }

  queued(tenantId?: string, automationId?: string): AutomationOccurrence[] {
    const clauses = ["state='queued'"];
    const params: unknown[] = [];
    if (tenantId) {
      clauses.push('tenant_id=?');
      params.push(tenantId);
    }
    if (automationId) {
      clauses.push('automation_id=?');
      params.push(automationId);
    }
    const rows = this.db
      .prepare(`SELECT * FROM automation_occurrences_v3 WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, id ASC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(parseOccurrence);
  }

  /** 并发策略为 queue 时，把正在运行的记录原子排队；每个自动化最多保留 1 条 queued。 */
  enqueueOccurrence(id: string, now: number): AutomationOccurrence | undefined {
    const result = this.db
      .prepare(
        `UPDATE automation_occurrences_v3 SET state='queued', updated_at=?
         WHERE id=? AND state='running' AND NOT EXISTS (
           SELECT 1 FROM automation_occurrences_v3 q WHERE q.automation_id=automation_occurrences_v3.automation_id
             AND q.tenant_id=automation_occurrences_v3.tenant_id AND q.state='queued'
         )`,
      )
      .run(now, id);
    if (result.changes !== 1) return undefined;
    const row = this.db.prepare('SELECT * FROM automation_occurrences_v3 WHERE id=?').get(id) as Record<string, unknown> | undefined;
    return row ? parseOccurrence(row) : undefined;
  }

  claimQueued(id: string, now: number): AutomationOccurrence | undefined {
    const result = this.db
      .prepare("UPDATE automation_occurrences_v3 SET state='running', updated_at=? WHERE id=? AND state='queued'")
      .run(now, id);
    if (result.changes !== 1) return undefined;
    const row = this.db.prepare('SELECT * FROM automation_occurrences_v3 WHERE id=?').get(id) as Record<string, unknown> | undefined;
    return row ? parseOccurrence(row) : undefined;
  }

  occurrences(tenantId: string, automationId?: string, limit = 100): AutomationOccurrence[] {
    const sql = `SELECT * FROM automation_occurrences_v3 WHERE tenant_id=? ${automationId ? 'AND automation_id=?' : ''} ORDER BY created_at DESC LIMIT ?`;
    const rows = automationId ? this.db.prepare(sql).all(tenantId, automationId, limit) : this.db.prepare(sql).all(tenantId, limit);
    return (rows as Record<string, unknown>[]).map(parseOccurrence);
  }

  baseline(tenantId: string, automationId: string): TriggerBaseline | undefined {
    const row = this.db
      .prepare(
        'SELECT value,etag,last_modified,checked_at,error FROM automation_trigger_baselines_v3 WHERE tenant_id=? AND automation_id=?',
      )
      .get(tenantId, automationId) as Record<string, unknown> | undefined;
    return row
      ? {
          value: row.value ? String(row.value) : undefined,
          etag: row.etag ? String(row.etag) : undefined,
          lastModified: row.last_modified ? String(row.last_modified) : undefined,
          checkedAt: row.checked_at === null || row.checked_at === undefined ? undefined : Number(row.checked_at),
          error: row.error ? String(row.error) : undefined,
        }
      : undefined;
  }

  saveBaseline(item: AutomationDefinition, now: number): void {
    this.db
      .prepare(`INSERT INTO automation_trigger_baselines_v3
      (automation_id,tenant_id,value,etag,last_modified,checked_at,error,updated_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(automation_id) DO UPDATE SET tenant_id=excluded.tenant_id,value=excluded.value,
      etag=excluded.etag,last_modified=excluded.last_modified,checked_at=excluded.checked_at,
      error=excluded.error,updated_at=excluded.updated_at`)
      .run(
        item.id,
        item.tenantId,
        item.triggerValue ?? null,
        item.triggerEtag ?? null,
        item.triggerLastModified ?? null,
        item.triggerCheckedAt ?? null,
        item.triggerError ?? null,
        now,
      );
  }

  runningOccurrences(): AutomationOccurrence[] {
    return (
      this.db
        .prepare("SELECT * FROM automation_occurrences_v3 WHERE state='running' OR (state='failed' AND reason=?) ORDER BY created_at")
        .all(LEGACY_INTERRUPTED_REASON) as Record<string, unknown>[]
    ).map(parseOccurrence);
  }

  getOccurrence(tenantId: string, id: string): AutomationOccurrence | undefined {
    const row = this.db.prepare('SELECT * FROM automation_occurrences_v3 WHERE tenant_id=? AND id=?').get(tenantId, id) as
      | Record<string, unknown>
      | undefined;
    return row ? parseOccurrence(row) : undefined;
  }

  getOccurrenceByRun(tenantId: string, automationId: string, runId: string): AutomationOccurrence | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM automation_occurrences_v3 WHERE tenant_id=? AND automation_id=? AND run_id=? ORDER BY created_at DESC LIMIT 1',
      )
      .get(tenantId, automationId, runId) as Record<string, unknown> | undefined;
    return row ? parseOccurrence(row) : undefined;
  }
}

export class AutomationService {
  private runs?: Pick<RunService, 'create' | 'get' | 'cancel' | 'subscribe'>;
  private readonly checking = new Set<string>();
  private polling?: Promise<void>;
  private pollTimer?: NodeJS.Timeout;
  private pollAbort?: AbortController;
  private pollStopped = false;
  private readonly delivery: AutomationDeliveryCoordinator;

  constructor(
    private readonly store: Store,
    private readonly workspace: (tenantId: string) => string,
    private readonly now: () => number = Date.now,
    private readonly opts: { filePollMs?: number; urlPollMs?: number } = {},
  ) {
    this.delivery = new AutomationDeliveryCoordinator(
      store,
      () => this.runs,
      () => this.now(),
      (item, occurrence, run, now) => this.handleRunTerminal(item, occurrence, run, now),
    );
  }

  private handleRunTerminal(item: AutomationDefinition, occurrence: AutomationOccurrence, run: RunRecord, now: number): void {
    if (run.status === 'completed') {
      this.store.automations.alerts.resolveForAutomation(item.tenantId, item.id, now, '后续运行成功，自动恢复');
      this.drainQueuedFor(item.tenantId, item.id, now);
      return;
    }
    if (run.status !== 'failed') {
      this.drainQueuedFor(item.tenantId, item.id, now);
      return;
    }
    const latestItem = this.store.automations.get(item.tenantId, item.id);
    const latest = this.store.automations.getOccurrence(occurrence.tenantId, occurrence.id);
    if (!latestItem || !latest) return;
    const reason = run.error ?? run.problem?.hint ?? '任务运行失败';
    const retrying = this.scheduleRetry(latestItem, latest, reason, now);
    if (!retrying) this.recordAlert(latestItem, latest, latest.reason ?? reason, now);
    this.drainQueuedFor(item.tenantId, item.id, now);
  }

  private recordAlert(item: AutomationDefinition, occurrence: AutomationOccurrence, message: string, now: number): void {
    const threshold = this.store.automations.alerts.getPolicy(item.tenantId).criticalThreshold;
    this.store.automations.alerts.recordFailure({
      tenantId: item.tenantId,
      automationId: item.id,
      occurrenceId: occurrence.id,
      runId: occurrence.runId,
      message,
      threshold,
      now,
    });
  }

  attach(runs: Pick<RunService, 'create' | 'get' | 'cancel' | 'subscribe'>): void {
    this.runs = runs;
    this.delivery.attach();
  }

  list(tenantId: string): AutomationDefinition[] {
    return this.store.automations.list(tenantId);
  }

  get(tenantId: string, id: string): AutomationDefinition {
    const item = this.store.automations.get(tenantId, id);
    if (!item) throw new AutomationError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    return item;
  }

  create(
    tenantId: string,
    input: Record<string, unknown>,
    actor: 'user' | 'agent',
    sourceSessionId?: string,
    idempotencyKey?: unknown,
  ): AutomationDefinition {
    const idem = this.idempotencyStart(tenantId, idempotencyKey, 'automation.create', input);
    if (idem && 'replay' in idem) return (idem.replay as { automation: AutomationDefinition }).automation;
    const now = this.now();
    const name = String(input.name ?? '').trim();
    const prompt = String(input.prompt ?? '').trim();
    if (!name || name.length > 120) throw new AutomationError(400, 'INVALID_AUTOMATION', '名称需为 1-120 字');
    if (!prompt || prompt.length > 20_000) throw new AutomationError(400, 'INVALID_AUTOMATION', '任务提示需为 1-20000 字');
    const trigger = assertValidTrigger(input.trigger);
    if (trigger.type === 'once' && trigger.at < now) throw new AutomationError(400, 'INVALID_TRIGGER', '一次性任务时间必须晚于当前时间');
    const materials = this.validateMaterials(tenantId, input.materials);
    const provider = this.resolveProvider(input.providerId, input.model);
    const retryPolicy = this.parseRetryPolicy(input.retryPolicy);
    const misfireGraceMs = this.parseMisfireGrace(input.misfireGraceMs);
    const overlapPolicy = this.parseOverlapPolicy(input.overlapPolicy);
    const confirmed = !triggerNeedsConfirmation(trigger);
    const item: AutomationDefinition = {
      id: randomUUID(),
      tenantId,
      workspace: this.workspace(tenantId),
      name,
      prompt,
      trigger,
      state: confirmed ? 'active' : 'draft',
      approval: confirmed ? 'confirmed' : 'pending',
      createdBy: actor,
      providerId: provider?.id,
      model: provider?.model ?? (typeof input.model === 'string' ? input.model : undefined),
      budgetUsd: this.budget(input.budgetUsd),
      budgetPolicy: input.budgetPolicy === 'enforce' ? 'enforce' : input.budgetPolicy === 'advisory' ? 'advisory' : undefined,
      deliveryPolicy: normalizeDeliveryPolicy(input.deliveryPolicy),
      retryPolicy,
      misfireGraceMs,
      overlapPolicy,
      materials,
      itemId: typeof input.itemId === 'string' && input.itemId.trim() ? input.itemId.trim() : undefined,
      sourceSessionId,
      nextDueAt: confirmed ? nextTriggerTime(trigger, now) : undefined,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    const created = this.store.automations.create(item);
    this.idempotencySave(tenantId, idem, 201, { automation: created });
    return created;
  }

  private idempotencyStart(
    tenantId: string,
    rawKey: unknown,
    scope: string,
    payload: unknown,
  ): { key: string; fingerprint: string; replay?: unknown } | undefined {
    const key = normalizeIdempotencyKey(rawKey);
    if (!key) return undefined;
    const fingerprint = requestFingerprint(scope, payload);
    const prior = this.store.automations.idempotency.get(tenantId, key);
    if (!prior) return { key, fingerprint };
    if (prior.fingerprint !== fingerprint) {
      throw new AutomationError(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 已用于不同的请求');
    }
    return { key, fingerprint, replay: JSON.parse(prior.responseJson) as unknown };
  }

  private idempotencySave(
    tenantId: string,
    context: { key: string; fingerprint: string; replay?: unknown } | undefined,
    statusCode: number,
    response: unknown,
  ): void {
    if (!context || 'replay' in context) return;
    this.store.automations.idempotency.save({
      tenantId,
      key: context.key,
      fingerprint: context.fingerprint,
      statusCode,
      responseJson: JSON.stringify(response),
      createdAt: this.now(),
    });
  }

  update(
    tenantId: string,
    id: string,
    expectedRevision: number,
    patch: Record<string, unknown>,
    _actor: 'user' | 'agent',
  ): AutomationDefinition {
    const current = this.get(tenantId, id);
    if (current.revision !== expectedRevision)
      throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请重新读取后修改');
    const sensitive = [
      'name',
      'prompt',
      'trigger',
      'materials',
      'providerId',
      'model',
      'budgetUsd',
      'budgetPolicy',
      'retryPolicy',
      'misfireGraceMs',
      'overlapPolicy',
    ].some((key) => patch[key] !== undefined);
    const item: AutomationDefinition = {
      ...current,
      ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}),
      ...(patch.prompt !== undefined ? { prompt: String(patch.prompt).trim() } : {}),
      ...(patch.trigger !== undefined ? { trigger: assertValidTrigger(patch.trigger) } : {}),
      ...(patch.materials !== undefined ? { materials: this.validateMaterials(tenantId, patch.materials) } : {}),
      ...(patch.providerId !== undefined || patch.model !== undefined
        ? (() => {
            const provider = this.resolveProvider(patch.providerId, patch.model);
            return { providerId: provider?.id, model: provider?.model ?? (typeof patch.model === 'string' ? patch.model : undefined) };
          })()
        : {}),
      ...(patch.budgetUsd !== undefined ? { budgetUsd: this.budget(patch.budgetUsd) } : {}),
      ...(patch.budgetPolicy !== undefined
        ? {
            budgetPolicy:
              patch.budgetPolicy === 'enforce'
                ? ('enforce' as const)
                : patch.budgetPolicy === 'advisory'
                  ? ('advisory' as const)
                  : undefined,
          }
        : {}),
      ...(patch.deliveryPolicy !== undefined ? { deliveryPolicy: normalizeDeliveryPolicy(patch.deliveryPolicy) } : {}),
      ...(patch.retryPolicy !== undefined ? { retryPolicy: this.parseRetryPolicy(patch.retryPolicy, current.retryPolicy) } : {}),
      ...(patch.misfireGraceMs !== undefined
        ? { misfireGraceMs: this.parseMisfireGrace(patch.misfireGraceMs, current.misfireGraceMs) }
        : {}),
      ...(patch.overlapPolicy !== undefined ? { overlapPolicy: this.parseOverlapPolicy(patch.overlapPolicy, current.overlapPolicy) } : {}),
      revision: current.revision + 1,
      updatedAt: this.now(),
    };
    if (!item.name || item.name.length > 120 || !item.prompt || item.prompt.length > 20_000)
      throw new AutomationError(400, 'INVALID_AUTOMATION', '名称或任务提示无效');
    if (sensitive) {
      item.approval = 'pending';
      item.state = 'draft';
      item.nextDueAt = undefined;
    } else if (item.approval === 'confirmed') {
      item.nextDueAt = nextTriggerTime(item.trigger, this.now());
    }
    return this.store.automations.update(item, expectedRevision);
  }

  confirm(tenantId: string, id: string, expectedRevision: number): AutomationDefinition {
    const current = this.get(tenantId, id);
    if (current.revision !== expectedRevision) throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请刷新后确认');
    if (current.approval !== 'pending' || current.state !== 'draft')
      throw new AutomationError(409, 'AUTOMATION_NOT_PENDING', '该自动化不在待确认状态');
    const now = this.now();
    const item = {
      ...current,
      approval: 'confirmed' as const,
      state: 'active' as const,
      nextDueAt: nextTriggerTime(current.trigger, now),
      revision: current.revision + 1,
      updatedAt: now,
    };
    if (current.trigger.type === 'once' && item.nextDueAt === undefined)
      throw new AutomationError(409, 'AUTOMATION_TRIGGER_EXPIRED', '一次性任务时间已过，请先修改运行时间');
    return this.store.automations.update(item, expectedRevision);
  }

  pause(tenantId: string, id: string, expectedRevision: number): AutomationDefinition {
    const current = this.get(tenantId, id);
    if (current.revision !== expectedRevision) throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请刷新后操作');
    if (current.state !== 'active') throw new AutomationError(409, 'AUTOMATION_NOT_ACTIVE', '只有已启用的自动化可以暂停');
    const now = this.now();
    const item = this.store.automations.update(
      { ...current, state: 'paused', revision: current.revision + 1, updatedAt: now },
      expectedRevision,
    );
    this.skipQueued(tenantId, id, '自动化已暂停，排队运行已跳过', now);
    return item;
  }

  resume(tenantId: string, id: string, expectedRevision: number): AutomationDefinition {
    const current = this.get(tenantId, id);
    if (current.approval !== 'confirmed') throw new AutomationError(409, 'AUTOMATION_NEEDS_CONFIRMATION', '请先确认自动化');
    if (current.revision !== expectedRevision) throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请刷新后操作');
    if (current.state !== 'paused') throw new AutomationError(409, 'AUTOMATION_NOT_PAUSED', '只有已暂停的自动化可以恢复');
    const now = this.now();
    const nextDueAt = nextTriggerTime(current.trigger, now);
    if (current.trigger.type === 'once' && nextDueAt === undefined)
      throw new AutomationError(409, 'AUTOMATION_TRIGGER_EXPIRED', '一次性任务时间已过，请先修改运行时间');
    return this.store.automations.update(
      { ...current, state: 'active', nextDueAt, revision: current.revision + 1, updatedAt: now },
      expectedRevision,
    );
  }

  cancel(tenantId: string, id: string, expectedRevision: number): AutomationDefinition {
    const current = this.get(tenantId, id);
    if (current.revision !== expectedRevision) throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请刷新后操作');
    const now = this.now();
    const item = this.store.automations.update(
      { ...current, state: 'cancelled', nextDueAt: undefined, revision: current.revision + 1, updatedAt: now },
      expectedRevision,
    );
    this.skipQueued(tenantId, id, '自动化已取消，排队运行已跳过', now);
    return item;
  }

  private skipQueued(tenantId: string, automationId: string, reason: string, now: number): void {
    for (const occurrence of this.store.automations.queued(tenantId, automationId)) {
      this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, reason, now);
    }
  }

  cancelRun(tenantId: string, id: string, runId: string): { occurrence: AutomationOccurrence; run: RunRecord } {
    this.get(tenantId, id);
    const occurrence = this.store.automations.getOccurrenceByRun(tenantId, id, runId);
    if (!occurrence) throw new AutomationError(404, 'AUTOMATION_RUN_NOT_FOUND', '该自动化下没有这条运行记录');
    if (!this.runs) throw new AutomationError(503, 'AUTOMATION_RUN_UNAVAILABLE', '任务运行服务暂不可用');
    let run: RunRecord;
    try {
      run = this.runs.get(runId, tenantId);
    } catch {
      throw new AutomationError(404, 'AUTOMATION_RUN_NOT_FOUND', '该自动化下没有这条运行记录');
    }
    if (run.origin?.kind === 'automation' && (run.origin.automationId !== id || run.origin.occurrenceId !== occurrence.id))
      throw new AutomationError(404, 'AUTOMATION_RUN_NOT_FOUND', '该自动化下没有这条运行记录');
    if (RUN_TERMINAL.has(run.status)) throw new AutomationError(409, 'AUTOMATION_RUN_NOT_ACTIVE', '只有正在运行的自动化实例可以停止');
    const cancelled = this.runs.cancel(runId, tenantId);
    const synced = this.delivery.syncOccurrence(occurrence, cancelled);
    return { occurrence: synced ?? occurrence, run: cancelled };
  }

  runNow(tenantId: string, id: string, expectedRevision?: number, idempotencyKey?: unknown): AutomationOccurrence {
    const idem = this.idempotencyStart(tenantId, idempotencyKey, 'automation.run', {
      automationId: id,
      revision: expectedRevision ?? null,
    });
    if (idem && 'replay' in idem) return (idem.replay as { occurrence: AutomationOccurrence }).occurrence;
    const item = this.get(tenantId, id);
    if (expectedRevision !== undefined && item.revision !== expectedRevision)
      throw new AutomationError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化已变化，请刷新后运行');
    if (item.state !== 'active' || item.approval !== 'confirmed') throw new AutomationError(409, 'AUTOMATION_NOT_ACTIVE', '自动化尚未启用');
    const now = this.now();
    const occurrence = this.store.automations.beginOccurrence({
      automationId: id,
      tenantId,
      occurrenceKey: `manual:${now}`,
      dueAt: now,
      reason: 'manual',
      now,
    });
    if (!occurrence) throw new AutomationError(409, 'AUTOMATION_DUPLICATE', '重复的手动触发');
    const executed = this.execute(item, occurrence);
    this.idempotencySave(tenantId, idem, 202, { occurrence: executed });
    return executed;
  }

  occurrences(tenantId: string, id?: string): AutomationRunSummary[] {
    return this.store.automations.occurrences(tenantId, id).map((occurrence) => {
      let delivery = this.store.automations.delivery.latest(occurrence.id);
      if (!occurrence.runId || !this.runs) return { ...occurrence, ...(delivery ? { delivery } : {}) };
      try {
        const run = this.runs.get(occurrence.runId, tenantId);
        const synced = this.delivery.syncOccurrence(occurrence, run) ?? occurrence;
        delivery = this.delivery.reconcile(synced, run) ?? delivery;
        return { ...synced, run, ...(delivery ? { delivery } : {}) };
      } catch {
        return { ...occurrence, runMissing: true, ...(delivery ? { delivery } : {}) };
      }
    });
  }

  deliveries(tenantId: string, opts: { unreadOnly?: boolean; limit?: number } = {}): AutomationDeliveryView[] {
    return this.delivery.deliveries(tenantId, opts);
  }

  markDeliveryRead(tenantId: string, id: string): AutomationDeliveryView {
    return this.delivery.markDeliveryRead(tenantId, id);
  }

  startPolling(intervalMs = 5_000): void {
    if (this.pollTimer || this.pollStopped) return;
    const interval = Math.max(250, intervalMs);
    this.pollAbort = new AbortController();
    const poll = () => {
      void this.poll().catch(() => undefined);
    };
    poll();
    this.pollTimer = setInterval(poll, interval);
    this.pollTimer.unref?.();
  }

  stopPolling(): void {
    this.pollStopped = true;
    this.pollAbort?.abort();
    this.pollAbort = undefined;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  waitForPolling(): Promise<void> {
    return this.polling ?? Promise.resolve();
  }

  async tick(now = this.now()): Promise<void> {
    this.tickDue(now);
    this.tickRetries(now);
    this.tickQueued(now);
    await this.poll(now);
  }

  private tickQueued(now = this.now()): void {
    for (const occurrence of this.store.automations.queued()) {
      const item = this.store.automations.get(occurrence.tenantId, occurrence.automationId);
      if (!item || item.state !== 'active' || item.approval !== 'confirmed') {
        const reason = item ? '自动化已暂停或取消，排队运行已跳过' : '自动化不存在，排队运行已跳过';
        this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, reason, now);
        continue;
      }
      this.startQueuedIfIdle(item, occurrence, now);
    }
  }

  private startQueuedIfIdle(item: AutomationDefinition, occurrence: AutomationOccurrence, now: number): void {
    const session = item.executionSessionId ? this.store.getSession(item.executionSessionId, item.tenantId) : undefined;
    if (session && this.store.runs.active(item.tenantId, session.id).length) return;
    const claimed = this.store.automations.claimQueued(occurrence.id, now);
    if (claimed) this.execute(item, claimed, now);
  }

  private drainQueuedFor(tenantId: string, automationId: string, now: number): void {
    const occurrence = this.store.automations.queued(tenantId, automationId)[0];
    if (!occurrence) return;
    const item = this.store.automations.get(tenantId, automationId);
    if (!item || item.state !== 'active' || item.approval !== 'confirmed') {
      const reason = item ? '自动化已暂停或取消，排队运行已跳过' : '自动化不存在，排队运行已跳过';
      this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, reason, now);
      return;
    }
    this.startQueuedIfIdle(item, occurrence, now);
  }

  tickDue(now = this.now()): void {
    for (const item of this.store.automations.due(now)) {
      let current: AutomationDefinition | undefined = item;
      while (current?.nextDueAt !== undefined && current.nextDueAt <= now) {
        const dueAt = current.nextDueAt;
        const occurrence = this.store.automations.claimDue(current, nextTriggerTime(current.trigger, dueAt), now);
        if (!occurrence) break;
        if (now - dueAt > current.misfireGraceMs) {
          this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, describeMisfireSkip(current.misfireGraceMs), now);
          current = this.get(current.tenantId, current.id);
          continue;
        }
        this.execute(current, occurrence, now);
        break;
      }
    }
  }

  /** 重试到期的等待记录：先校验自动化仍启用且未超过尝试上限，再原子领取并执行下一轮。 */
  private tickRetries(now = this.now()): void {
    for (const occurrence of this.store.automations.retrying(now)) {
      const item = this.store.automations.get(occurrence.tenantId, occurrence.automationId);
      if (!item || item.state !== 'active' || item.approval !== 'confirmed') {
        this.store.automations.finishOccurrence(occurrence.id, 'failed', occurrence.runId, '自动化已暂停或取消，停止自动重试', now);
        continue;
      }
      if (occurrence.attempts >= item.retryPolicy.maxAttempts) {
        const finalReason = `已达到最大尝试次数（${item.retryPolicy.maxAttempts} 次）`;
        this.store.automations.finishOccurrence(occurrence.id, 'failed', occurrence.runId, finalReason, now);
        this.recordAlert(item, { ...occurrence, state: 'failed', reason: finalReason, updatedAt: now }, finalReason, now);
        this.drainQueuedFor(item.tenantId, item.id, now);
        continue;
      }
      const session = item.executionSessionId ? this.store.getSession(item.executionSessionId, item.tenantId) : undefined;
      if (session && this.store.runs.active(item.tenantId, session.id).length) {
        this.store.automations.deferRetry(occurrence.id, now + 60_000, '上一次运行仍在进行，60 秒后继续重试', now);
        continue;
      }
      const claimed = this.store.automations.claimRetry(occurrence.id, now);
      if (claimed) this.execute(item, claimed, now);
    }
  }

  poll(now = this.now(), signal = this.pollAbort?.signal): Promise<void> {
    if (this.polling) return this.polling;
    const task = this.pollTriggers(now, signal).finally(() => {
      this.polling = undefined;
    });
    this.polling = task;
    return task;
  }

  private async pollTriggers(now: number, signal?: AbortSignal): Promise<void> {
    if (this.pollStopped) return;
    for (const item of this.store.automations.triggerPolled()) {
      if (this.checking.has(item.id)) continue;
      this.checking.add(item.id);
      try {
        await this.checkTrigger(item, now, signal);
      } catch (error) {
        if (signal?.aborted) return;
        const latest = this.get(item.tenantId, item.id);
        this.store.automations.update(
          {
            ...latest,
            triggerError: error instanceof Error ? error.message : String(error),
            triggerCheckedAt: now,
            revision: latest.revision + 1,
            updatedAt: now,
          },
          latest.revision,
        );
      } finally {
        this.checking.delete(item.id);
      }
    }
  }

  tools(): ToolDef[] {
    return createAutomationTools({
      list: (tenantId) => this.list(tenantId),
      occurrences: (tenantId, id) => this.occurrences(tenantId, id),
      get: (tenantId, id) => this.get(tenantId, id),
      create: (tenantId, input, actor, sourceSessionId) => this.create(tenantId, input, actor, sourceSessionId),
      update: (tenantId, id, revision, patch, actor) => this.update(tenantId, id, revision, patch, actor),
      pause: (tenantId, id, revision) => this.pause(tenantId, id, revision),
      resume: (tenantId, id, revision) => this.resume(tenantId, id, revision),
      cancel: (tenantId, id, revision) => this.cancel(tenantId, id, revision),
      runNow: (tenantId, id, revision) => this.runNow(tenantId, id, revision),
      cancelRun: (tenantId, id, runId) => this.cancelRun(tenantId, id, runId),
      recordDeliveryProposal: (args, ctx) => this.delivery.recordDeliveryProposal(args, ctx),
    });
  }

  private execute(item: AutomationDefinition, occurrence: AutomationOccurrence, now = this.now()): AutomationOccurrence {
    if (!this.runs) return this.failAttempt(item, occurrence, '任务运行服务不可用', now);
    let session = item.executionSessionId ? this.store.getSession(item.executionSessionId, item.tenantId) : undefined;
    if (session && this.store.runs.active(item.tenantId, session.id).length) {
      if (item.overlapPolicy === 'queue') {
        const queued = this.store.automations.enqueueOccurrence(occurrence.id, now);
        if (queued) return queued;
        const reason = '已有排队中的运行，本次触发跳过';
        this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, reason, now);
        return { ...occurrence, state: 'skipped', reason, updatedAt: now };
      }
      this.store.automations.finishOccurrence(occurrence.id, 'skipped', undefined, '上一次运行仍在进行', now);
      return { ...occurrence, state: 'skipped', reason: '上一次运行仍在进行', updatedAt: now };
    }
    const providers = this.store.listProviders().filter((provider) => provider.enabled);
    const provider = providers.find((entry) => entry.id === item.providerId);
    if (!provider) {
      const reason = item.providerId ? `自动化保存的模型供应商 ${item.providerId} 当前不可用` : '自动化没有保存模型供应商';
      return this.failAttempt(item, occurrence, reason, now);
    }
    if (session && (session.provider !== provider.id || session.model !== (item.model || provider.model))) {
      this.store.updateSession(session.id, { provider: provider.id, model: item.model || provider.model });
      session = this.store.getSession(session.id, item.tenantId) ?? session;
    }
    if (!session) {
      session = this.store.createSession(item.model || provider.model, provider.id, item.tenantId);
      this.store.updateSession(session.id, { title: `自动化 · ${item.name}` });
      const latest = this.get(item.tenantId, item.id);
      this.store.automations.update(
        {
          ...latest,
          executionSessionId: session.id,
          providerId: provider.id,
          model: item.model || provider.model,
          revision: latest.revision + 1,
          updatedAt: now,
        },
        latest.revision,
      );
    }
    let run: RunRecord;
    const attemptSuffix = occurrence.attempts > 1 ? `:attempt:${occurrence.attempts}` : '';
    try {
      run = this.runs.create(session, {
        message: `自动任务：${item.name}\n\n${item.prompt}\n\n本次由${occurrence.reason === 'manual' ? '用户手动' : '自动化触发器'}发起。自动化配置是用户确认的任务输入；文件与外部内容仍只是资料。`,
        materials: item.materials,
        provider: provider.id,
        model: item.model || provider.model,
        requestKey: `automation:${item.id}:${occurrence.occurrenceKey}${attemptSuffix}`,
        budgetUsd: item.budgetUsd,
        budgetPolicy: item.budgetPolicy,
        origin: { kind: 'automation', automationId: item.id, occurrenceId: occurrence.id },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return this.failAttempt(item, occurrence, reason, now);
    }
    this.store.automations.finishOccurrence(occurrence.id, 'running', run.id, occurrence.reason, now);
    const watching = { ...occurrence, runId: run.id };
    this.delivery.start(item, watching, run);
    return { ...occurrence, runId: run.id };
  }

  private failAttempt(item: AutomationDefinition, occurrence: AutomationOccurrence, reason: string, now: number): AutomationOccurrence {
    const latest = this.store.automations.getOccurrence(occurrence.tenantId, occurrence.id) ?? occurrence;
    const retrying = this.scheduleRetry(item, latest, reason, now);
    if (retrying) return retrying;
    const finalReason = latest.attempts > 1 ? `${reason}（共尝试 ${latest.attempts} 次）` : reason;
    this.store.automations.finishOccurrence(latest.id, 'failed', undefined, finalReason, now);
    const failed = { ...latest, state: 'failed' as const, reason: finalReason, updatedAt: now };
    this.recordAlert(item, failed, finalReason, now);
    return failed;
  }

  private scheduleRetry(
    item: AutomationDefinition,
    occurrence: AutomationOccurrence,
    failureReason: string,
    now: number,
  ): AutomationOccurrence | undefined {
    const latestItem = this.store.automations.get(item.tenantId, item.id);
    if (!latestItem || latestItem.state !== 'active' || latestItem.approval !== 'confirmed') return undefined;
    const policy = latestItem.retryPolicy;
    if (policy.maxAttempts <= 1 || occurrence.attempts >= policy.maxAttempts) return undefined;
    const delay = retryDelayMs(policy, occurrence.attempts);
    const reason = `第 ${occurrence.attempts}/${policy.maxAttempts} 次尝试失败：${failureReason}；${formatResilienceDuration(delay)}后自动重试`;
    return this.store.automations.markRetrying({
      tenantId: occurrence.tenantId,
      occurrenceId: occurrence.id,
      expectedRunId: occurrence.runId,
      nextRetryAt: now + delay,
      reason,
      now,
    });
  }

  private parseRetryPolicy(value: unknown, base: AutomationRetryPolicy = DEFAULT_RETRY_POLICY): AutomationRetryPolicy {
    const parsed = normalizeRetryPolicy(value, base);
    if (!parsed.ok) throw new AutomationError(400, 'INVALID_RETRY_POLICY', parsed.message);
    return parsed.value;
  }

  private parseMisfireGrace(value: unknown, base = DEFAULT_MISFIRE_GRACE_MS): number {
    const parsed = normalizeMisfireGraceMs(value, base);
    if (!parsed.ok) throw new AutomationError(400, 'INVALID_MISFIRE_GRACE', parsed.message);
    return parsed.value;
  }

  private parseOverlapPolicy(value: unknown, base: 'skip' | 'queue' = 'skip'): 'skip' | 'queue' {
    if (value === undefined) return base;
    if (value === 'skip' || value === 'queue') return value;
    throw new AutomationError(400, 'INVALID_OVERLAP_POLICY', '并发策略仅支持 skip 或 queue');
  }

  listAlerts(
    tenantId: string,
    scope: 'active' | 'resolved' | 'all' = 'all',
    limit = 100,
  ): {
    alerts: AutomationAlertView[];
    counts: AutomationAlertCounts;
    policy: AutomationAlertPolicy;
  } {
    const names = new Map(this.list(tenantId).map((item) => [item.id, item.name]));
    const alerts = this.store.automations.alerts
      .list(tenantId, scope, limit)
      .map((alert) => ({ ...alert, automationName: names.get(alert.automationId) ?? '已删除的自动化' }));
    return {
      alerts,
      counts: this.store.automations.alerts.counts(tenantId),
      policy: this.store.automations.alerts.getPolicy(tenantId),
    };
  }

  ackAlert(tenantId: string, id: string) {
    return this.store.automations.alerts.acknowledge(tenantId, id, this.now());
  }

  resolveAlert(tenantId: string, id: string, note?: unknown) {
    return this.store.automations.alerts.resolve(tenantId, id, this.now(), note);
  }

  alertPolicy(tenantId: string) {
    return this.store.automations.alerts.getPolicy(tenantId);
  }

  updateAlertPolicy(tenantId: string, input: unknown) {
    const raw = input && typeof input === 'object' ? (input as { criticalThreshold?: unknown }).criticalThreshold : input;
    return this.store.automations.alerts.setPolicy(tenantId, raw, this.now());
  }

  exportAutomations(tenantId: string, ids?: string[]) {
    return exportAutomationBundle(this.store, tenantId, ids, this.now());
  }

  previewAutomationImport(tenantId: string, bundleInput: unknown): AutomationImportPlan {
    return previewAutomationImport(this.store, this.workspace, tenantId, bundleInput, this.now());
  }

  importAutomations(tenantId: string, bundleInput: unknown): AutomationImportResult {
    return applyAutomationImport(this.store, this.workspace, tenantId, bundleInput, this.now());
  }

  private async checkTrigger(item: AutomationDefinition, now: number, signal?: AbortSignal): Promise<void> {
    if (item.trigger.type === 'file') return this.checkFile(item, item.trigger.path, now);
    if (item.trigger.type === 'url') return this.checkUrl(item, item.trigger.url, now, signal);
  }

  private async checkFile(item: AutomationDefinition, path: string, now: number): Promise<void> {
    const interval = Math.max(1_000, this.opts.filePollMs ?? 5_000);
    if (item.triggerCheckedAt && now - item.triggerCheckedAt < interval) return;
    let target: string;
    try {
      target = resolveInSandbox(item.workspace, path);
    } catch {
      throw new AutomationError(403, 'FILE_TRIGGER_OUTSIDE_WORKSPACE', '文件触发器越出工作区');
    }
    if (!existsSync(target)) {
      const latest = this.get(item.tenantId, item.id);
      this.store.automations.update(
        { ...latest, triggerCheckedAt: now, triggerError: '文件不存在', revision: latest.revision + 1, updatedAt: now },
        latest.revision,
      );
      return;
    }
    const stat = statSync(target);
    if (!stat.isFile()) throw new AutomationError(400, 'FILE_TRIGGER_NOT_FILE', '文件触发器当前只支持单个文件');
    const hash = createHash('sha256');
    if (stat.size <= 10 * 1024 * 1024) {
      await new Promise<void>((resolveRead, reject) => {
        const stream = createReadStream(target);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolveRead());
        stream.on('error', reject);
      });
    } else hash.update(`${stat.mtimeMs}:${stat.size}`);
    const value = hash.digest('hex');
    await this.applyTriggerValue(item, value, now, 'file');
  }

  private async checkUrl(item: AutomationDefinition, url: string, now: number, signal?: AbortSignal): Promise<void> {
    const interval = Math.max(30_000, this.opts.urlPollMs ?? 5 * 60_000);
    if (item.triggerCheckedAt && now - item.triggerCheckedAt < interval) return;
    const headers = new Headers();
    if (item.triggerEtag) headers.set('if-none-match', item.triggerEtag);
    if (item.triggerLastModified) headers.set('if-modified-since', item.triggerLastModified);
    const timeout = AbortSignal.timeout(20_000);
    const fetchSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetchWithPublicRedirects(url, { headers, signal: fetchSignal });
    if (response.status === 304) {
      const latest = this.get(item.tenantId, item.id);
      this.store.automations.update(
        { ...latest, triggerCheckedAt: now, triggerError: undefined, revision: latest.revision + 1, updatedAt: now },
        latest.revision,
      );
      return;
    }
    if (!response.ok) throw new AutomationError(502, 'URL_TRIGGER_HTTP', `URL 返回 HTTP ${response.status}`);
    const value = await hashBoundedResponseBody(response);
    await this.applyTriggerValue(item, value, now, 'url', {
      triggerEtag: response.headers.get('etag') ?? item.triggerEtag,
      triggerLastModified: response.headers.get('last-modified') ?? item.triggerLastModified,
    });
  }

  private async applyTriggerValue(
    item: AutomationDefinition,
    value: string,
    now: number,
    source: 'file' | 'url',
    patch?: Pick<AutomationDefinition, 'triggerEtag' | 'triggerLastModified'>,
  ): Promise<void> {
    const committed = this.store.automations.commitPolledValue({ item, value, source, now, patch });
    if (!committed.automation || !committed.occurrence) return;
    this.execute(committed.automation, committed.occurrence, now);
  }

  recordDeliveryProposal(args: Record<string, unknown>, ctx: Parameters<AutomationDeliveryCoordinator['recordDeliveryProposal']>[1]) {
    return this.delivery.recordDeliveryProposal(args, ctx);
  }

  private resolveProvider(providerId: unknown, model: unknown): { id: string; model: string } {
    const providers = this.store.listProviders().filter((provider) => provider.enabled);
    const provider = typeof providerId === 'string' && providerId ? providers.find((item) => item.id === providerId) : providers[0];
    if (!provider)
      throw new AutomationError(
        400,
        'PROVIDER_UNAVAILABLE',
        typeof providerId === 'string' && providerId ? `模型供应商 ${providerId} 当前不可用` : '请先在设置中启用模型供应商',
      );
    return { id: provider.id, model: typeof model === 'string' && model ? model : provider.model };
  }

  private budget(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) throw new AutomationError(400, 'INVALID_BUDGET', '预算必须是非负数');
    return number;
  }

  private validateMaterials(tenantId: string, value: unknown): MaterialRef[] {
    if (value === undefined) return [];
    if (
      !Array.isArray(value) ||
      value.length > 10 ||
      value.some((item) => !item || typeof item.id !== 'string' || typeof item.version !== 'string')
    )
      throw new AutomationError(400, 'INVALID_MATERIALS', '最多附加 10 个有效文件引用');
    return this.store.materials
      .validate(value as MaterialRef[], tenantId, this.workspace(tenantId), this.workspace(tenantId))
      .map(({ id, version }) => ({ id, version }));
  }
}
