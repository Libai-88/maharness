import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { AutomationError } from './automation-errors';

export type AutomationAlertSeverity = 'warning' | 'critical';
export type AutomationAlertStatus = 'open' | 'acknowledged' | 'resolved';

export interface AutomationAlert {
  id: string;
  tenantId: string;
  automationId: string;
  status: AutomationAlertStatus;
  severity: AutomationAlertSeverity;
  occurrenceCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  acknowledgedAt?: number;
  resolvedAt?: number;
  resolutionNote?: string;
  lastOccurrenceId?: string;
  lastRunId?: string;
  message: string;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationAlertView extends AutomationAlert {
  automationName: string;
}

export interface AutomationAlertPolicy {
  criticalThreshold: number;
  updatedAt?: number;
}

export interface AutomationAlertCounts {
  open: number;
  acknowledged: number;
  resolved: number;
  active: number;
  total: number;
}

export const DEFAULT_ALERT_CRITICAL_THRESHOLD = 3;
const MAX_CRITICAL_THRESHOLD = 20;
const RESOLVED_RETENTION = 200;
const MAX_MESSAGE_LENGTH = 500;

export function parseCriticalThreshold(value: unknown): number {
  const threshold = Number(value);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > MAX_CRITICAL_THRESHOLD) {
    throw new AutomationError(400, 'INVALID_ALERT_POLICY', `告警严重度阈值需为 1-${MAX_CRITICAL_THRESHOLD} 的整数`);
  }
  return threshold;
}

function parseAlert(row: Record<string, unknown>): AutomationAlert {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    automationId: String(row.automation_id),
    status: row.status as AutomationAlertStatus,
    severity: row.severity === 'critical' ? 'critical' : 'warning',
    occurrenceCount: Number(row.occurrence_count),
    firstSeenAt: Number(row.first_seen_at),
    lastSeenAt: Number(row.last_seen_at),
    acknowledgedAt: row.acknowledged_at == null ? undefined : Number(row.acknowledged_at),
    resolvedAt: row.resolved_at == null ? undefined : Number(row.resolved_at),
    resolutionNote: row.resolution_note ? String(row.resolution_note) : undefined,
    lastOccurrenceId: row.last_occurrence_id ? String(row.last_occurrence_id) : undefined,
    lastRunId: row.last_run_id ? String(row.last_run_id) : undefined,
    message: String(row.message),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface RecordFailureInput {
  tenantId: string;
  automationId: string;
  occurrenceId: string;
  runId?: string;
  message: string;
  threshold: number;
  now: number;
}

/** 自动化失败事件聚合成按自动化归并的 incident；重复 finalize 同一 occurrence 不重复计数。 */
export class AutomationAlertRepository {
  private listener?: (alert: AutomationAlert, kind: 'firing' | 'resolved' | 'escalated') => void;

  constructor(private readonly db: Database.Database) {}

  /** 可选通知钩子（Alertmanager pipeline 挂钩）；监听器异常绝不阻断告警主事务。 */
  setListener(listener?: (alert: AutomationAlert, kind: 'firing' | 'resolved' | 'escalated') => void): void {
    this.listener = listener;
  }

  private emit(alert: AutomationAlert, kind: 'firing' | 'resolved' | 'escalated'): void {
    try {
      this.listener?.(alert, kind);
    } catch {
      // 外部通知入队失败不影响本地告警与运行结果落库。
    }
  }

  getPolicy(tenantId: string): AutomationAlertPolicy {
    const row = this.db
      .prepare('SELECT critical_threshold, updated_at FROM automation_alert_policies_v1 WHERE tenant_id=?')
      .get(tenantId) as Record<string, unknown> | undefined;
    if (!row) return { criticalThreshold: DEFAULT_ALERT_CRITICAL_THRESHOLD };
    const threshold = Number(row.critical_threshold);
    return {
      criticalThreshold:
        Number.isInteger(threshold) && threshold >= 1 && threshold <= MAX_CRITICAL_THRESHOLD ? threshold : DEFAULT_ALERT_CRITICAL_THRESHOLD,
      updatedAt: Number(row.updated_at),
    };
  }

  setPolicy(tenantId: string, thresholdInput: unknown, now: number): AutomationAlertPolicy {
    const threshold = parseCriticalThreshold(thresholdInput);
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO automation_alert_policies_v1 (tenant_id, critical_threshold, updated_at) VALUES (?,?,?)
           ON CONFLICT(tenant_id) DO UPDATE SET critical_threshold=excluded.critical_threshold, updated_at=excluded.updated_at`,
        )
        .run(tenantId, threshold, now);
      this.db
        .prepare(
          `UPDATE automation_alerts_v1
           SET severity = CASE WHEN occurrence_count >= ? THEN 'critical' ELSE 'warning' END, updated_at=?
           WHERE tenant_id=? AND status != 'resolved'`,
        )
        .run(threshold, now, tenantId);
    })();
    return this.getPolicy(tenantId);
  }

  get(tenantId: string, id: string): AutomationAlert | undefined {
    const row = this.db.prepare('SELECT * FROM automation_alerts_v1 WHERE tenant_id=? AND id=?').get(tenantId, id) as
      | Record<string, unknown>
      | undefined;
    return row ? parseAlert(row) : undefined;
  }

  list(tenantId: string, scope: 'active' | 'resolved' | 'all' = 'all', limit = 100): AutomationAlert[] {
    const cap = Math.max(1, Math.min(200, limit));
    const where =
      scope === 'active'
        ? "tenant_id=? AND status != 'resolved'"
        : scope === 'resolved'
          ? "tenant_id=? AND status = 'resolved'"
          : 'tenant_id=?';
    const rows = this.db
      .prepare(
        `SELECT * FROM automation_alerts_v1 WHERE ${where}
         ORDER BY CASE status WHEN 'resolved' THEN 2 WHEN 'acknowledged' THEN 1 ELSE 0 END, last_seen_at DESC LIMIT ?`,
      )
      .all(tenantId, cap) as Record<string, unknown>[];
    return rows.map(parseAlert);
  }

  counts(tenantId: string): AutomationAlertCounts {
    const rows = this.db
      .prepare('SELECT status, COUNT(*) AS count FROM automation_alerts_v1 WHERE tenant_id=? GROUP BY status')
      .all(tenantId) as { status: string; count: number }[];
    const counts: AutomationAlertCounts = { open: 0, acknowledged: 0, resolved: 0, active: 0, total: 0 };
    for (const row of rows) {
      const count = Number(row.count);
      if (row.status === 'open') counts.open = count;
      else if (row.status === 'acknowledged') counts.acknowledged = count;
      else if (row.status === 'resolved') counts.resolved = count;
    }
    counts.active = counts.open + counts.acknowledged;
    counts.total = counts.open + counts.acknowledged + counts.resolved;
    return counts;
  }

  recordFailure(input: RecordFailureInput): AutomationAlert {
    const result = this.db.transaction(() => {
      const message = input.message.trim().slice(0, MAX_MESSAGE_LENGTH) || '自动化运行失败';
      const existingRow = this.db
        .prepare(
          "SELECT * FROM automation_alerts_v1 WHERE tenant_id=? AND automation_id=? AND status != 'resolved' ORDER BY created_at DESC LIMIT 1",
        )
        .get(input.tenantId, input.automationId) as Record<string, unknown> | undefined;
      const prevCount = existingRow ? Number(existingRow.occurrence_count) : 0;
      const alert = existingRow ? this.updateExisting(parseAlert(existingRow), input, message) : this.createAlert(input, message);
      return { alert, notify: !existingRow || alert.occurrenceCount > prevCount };
    })();
    if (result.notify) this.emit(result.alert, 'firing');
    return result.alert;
  }

  private updateExisting(existing: AutomationAlert, input: RecordFailureInput, message: string): AutomationAlert {
    if (existing.lastOccurrenceId === input.occurrenceId) {
      this.db
        .prepare('UPDATE automation_alerts_v1 SET message=?, last_seen_at=?, last_run_id=COALESCE(?, last_run_id), updated_at=? WHERE id=?')
        .run(message, input.now, input.runId ?? null, input.now, existing.id);
      return { ...existing, message, lastSeenAt: input.now, updatedAt: input.now };
    }
    const occurrenceCount = existing.occurrenceCount + 1;
    const severity: AutomationAlertSeverity = occurrenceCount >= input.threshold ? 'critical' : 'warning';
    this.db
      .prepare(
        `UPDATE automation_alerts_v1 SET status='open', acknowledged_at=NULL, severity=?, occurrence_count=?,
         last_seen_at=?, last_occurrence_id=?, last_run_id=COALESCE(?, last_run_id), message=?, updated_at=? WHERE id=?`,
      )
      .run(severity, occurrenceCount, input.now, input.occurrenceId, input.runId ?? null, message, input.now, existing.id);
    return {
      ...existing,
      status: 'open' as const,
      acknowledgedAt: undefined,
      severity,
      occurrenceCount,
      lastSeenAt: input.now,
      lastOccurrenceId: input.occurrenceId,
      lastRunId: input.runId ?? existing.lastRunId,
      message,
      updatedAt: input.now,
    };
  }

  private createAlert(input: RecordFailureInput, message: string): AutomationAlert {
    const alert: AutomationAlert = {
      id: randomUUID(),
      tenantId: input.tenantId,
      automationId: input.automationId,
      status: 'open',
      severity: input.threshold <= 1 ? 'critical' : 'warning',
      occurrenceCount: 1,
      firstSeenAt: input.now,
      lastSeenAt: input.now,
      ...(input.runId ? { lastRunId: input.runId } : {}),
      lastOccurrenceId: input.occurrenceId,
      message,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.db
      .prepare(
        `INSERT INTO automation_alerts_v1
        (id,tenant_id,automation_id,status,severity,occurrence_count,first_seen_at,last_seen_at,last_occurrence_id,last_run_id,message,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        alert.id,
        alert.tenantId,
        alert.automationId,
        alert.status,
        alert.severity,
        alert.occurrenceCount,
        alert.firstSeenAt,
        alert.lastSeenAt,
        alert.lastOccurrenceId ?? null,
        alert.lastRunId ?? null,
        alert.message,
        alert.createdAt,
        alert.updatedAt,
      );
    this.pruneResolved(input.tenantId);
    return alert;
  }

  acknowledge(tenantId: string, id: string, now: number): AutomationAlert {
    const alert = this.get(tenantId, id);
    if (!alert) throw new AutomationError(404, 'AUTOMATION_ALERT_NOT_FOUND', '告警不存在');
    if (alert.status === 'resolved') throw new AutomationError(409, 'AUTOMATION_ALERT_RESOLVED', '告警已解决，无需确认');
    if (alert.status === 'acknowledged') return alert;
    this.db
      .prepare("UPDATE automation_alerts_v1 SET status='acknowledged', acknowledged_at=?, updated_at=? WHERE tenant_id=? AND id=?")
      .run(now, now, tenantId, id);
    return { ...alert, status: 'acknowledged', acknowledgedAt: now, updatedAt: now };
  }

  resolve(tenantId: string, id: string, now: number, noteInput?: unknown): AutomationAlert {
    const alert = this.get(tenantId, id);
    if (!alert) throw new AutomationError(404, 'AUTOMATION_ALERT_NOT_FOUND', '告警不存在');
    if (alert.status === 'resolved') return alert;
    if (noteInput !== undefined && noteInput !== null && typeof noteInput !== 'string') {
      throw new AutomationError(400, 'INVALID_ALERT_NOTE', '解决说明必须是文本');
    }
    const note = (typeof noteInput === 'string' ? noteInput.trim() : '').slice(0, 200) || '手动标记已解决';
    this.db
      .prepare(
        "UPDATE automation_alerts_v1 SET status='resolved', resolved_at=?, resolution_note=?, updated_at=? WHERE tenant_id=? AND id=?",
      )
      .run(now, note, now, tenantId, id);
    const updated = { ...alert, status: 'resolved' as const, resolvedAt: now, resolutionNote: note, updatedAt: now };
    this.emit(updated, 'resolved');
    return updated;
  }

  /** 未确认告警超时升级：升为 critical、重新打开待确认状态并触发升级通知事件。 */
  escalate(tenantId: string, id: string, now: number): AutomationAlert {
    const alert = this.get(tenantId, id);
    if (!alert) throw new AutomationError(404, 'AUTOMATION_ALERT_NOT_FOUND', '告警不存在');
    if (alert.status === 'resolved') return alert;
    this.db
      .prepare(
        "UPDATE automation_alerts_v1 SET status='open', severity='critical', acknowledged_at=NULL, updated_at=? WHERE tenant_id=? AND id=?",
      )
      .run(now, tenantId, id);
    const updated: AutomationAlert = {
      ...alert,
      status: 'open',
      severity: 'critical',
      acknowledgedAt: undefined,
      updatedAt: now,
    };
    this.emit(updated, 'escalated');
    return updated;
  }

  resolveForAutomation(tenantId: string, automationId: string, now: number, note = '后续运行成功，自动恢复'): number {
    const affected = (
      this.db
        .prepare("SELECT * FROM automation_alerts_v1 WHERE tenant_id=? AND automation_id=? AND status != 'resolved'")
        .all(tenantId, automationId) as Record<string, unknown>[]
    ).map(parseAlert);
    const result = this.db
      .prepare(
        "UPDATE automation_alerts_v1 SET status='resolved', resolved_at=?, resolution_note=?, updated_at=? WHERE tenant_id=? AND automation_id=? AND status != 'resolved'",
      )
      .run(now, note.slice(0, 200), now, tenantId, automationId);
    for (const alert of affected) {
      this.emit({ ...alert, status: 'resolved', resolvedAt: now, resolutionNote: note.slice(0, 200), updatedAt: now }, 'resolved');
    }
    return result.changes;
  }

  private pruneResolved(tenantId: string): void {
    this.db
      .prepare(
        `DELETE FROM automation_alerts_v1 WHERE tenant_id=? AND status='resolved' AND id NOT IN (
          SELECT id FROM automation_alerts_v1 WHERE tenant_id=? AND status='resolved'
          ORDER BY COALESCE(resolved_at, updated_at) DESC, id DESC LIMIT ?
        )`,
      )
      .run(tenantId, tenantId, RESOLVED_RETENTION);
  }
}
