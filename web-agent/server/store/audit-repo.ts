// server/store/audit-repo.ts —— 授权审计表的查询/分页/聚合实现（Store 只保留薄委托，控制文件预算）。
import type Database from 'better-sqlite3';
import type {
  AuthorizationAuditOutcome,
  AuthorizationAuditPage,
  AuthorizationAuditQuery,
  AuthorizationAuditRow,
  AuthorizationAuditStats,
} from './audit-types';

import { applyAuditRetentionDeletes, type AuditRetentionPolicy, getAuditRetentionPolicy, previewAuditRetention } from './audit-retention';

const OUTCOMES: readonly AuthorizationAuditOutcome[] = ['granted', 'denied', 'connected', 'disconnected'];
const OUTCOME_SET = new Set<string>(OUTCOMES);
const MAX_LIMIT = 500;
const MAX_OFFSET = 100_000;
const DAY_MS = 86_400_000;

export type AuthorizationAuditEntry = Omit<AuthorizationAuditRow, 'id' | 'occurredAt'> & { occurredAt?: number };

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Math.floor(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

function whereClause(query: AuthorizationAuditQuery): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.outcome && OUTCOME_SET.has(query.outcome)) {
    clauses.push('outcome = ?');
    params.push(query.outcome);
  }
  if (query.capability) {
    clauses.push('capability = ?');
    params.push(query.capability);
  }
  if (query.subject) {
    clauses.push('subject = ?');
    params.push(query.subject);
  }
  if (query.q) {
    clauses.push(
      "(subject LIKE ? ESCAPE '\\' OR capability LIKE ? ESCAPE '\\' OR object LIKE ? ESCAPE '\\' OR COALESCE(reason, '') LIKE ? ESCAPE '\\')",
    );
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern, pattern, pattern);
  }
  if (Number.isFinite(query.from)) {
    clauses.push('occurred_at >= ?');
    params.push(query.from);
  }
  if (Number.isFinite(query.to)) {
    clauses.push('occurred_at <= ?');
    params.push(query.to);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export function appendAuditEntry(
  db: Database.Database,
  entry: AuthorizationAuditEntry,
  policy: AuditRetentionPolicy = getAuditRetentionPolicy(),
): void {
  const now = entry.occurredAt ?? Date.now();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO authorization_audit (occurred_at, outcome, subject, capability, object, reason)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(now, entry.outcome, entry.subject, entry.capability, entry.object, entry.reason);
    applyAuditRetentionDeletes(db, policy, now);
  });
  tx();
}

export function runAuditRetention(
  db: Database.Database,
  policy: AuditRetentionPolicy,
  execute: boolean,
  now = Date.now(),
): { deleted: number; remaining: number; preview?: import('./audit-retention').AuditRetentionPreview } {
  if (!execute) {
    const preview = previewAuditRetention(db, policy, now);
    return { deleted: preview.totalToDelete, remaining: preview.remainingAfter, preview };
  }
  const tx = db.transaction(() => {
    const deleted = applyAuditRetentionDeletes(db, policy, now);
    return { deleted, remaining: previewAuditRetention(db, policy, now).remainingAfter };
  });
  return tx();
}

export function listAuditRows(db: Database.Database, limit = 100): AuthorizationAuditRow[] {
  return listAuditPage(db, { limit }).events;
}

export function listAuditPage(db: Database.Database, query: AuthorizationAuditQuery = {}): AuthorizationAuditPage {
  const limit = clampInt(query.limit, 100, 1, MAX_LIMIT);
  const offset = clampInt(query.offset, 0, 0, MAX_OFFSET);
  const where = whereClause(query);
  const totalRow = db.prepare(`SELECT COUNT(*) AS count FROM authorization_audit ${where.sql}`).get(...where.params) as {
    count: number;
  };
  const events = db
    .prepare(
      `SELECT id, occurred_at AS occurredAt, outcome, subject, capability, object, reason
       FROM authorization_audit ${where.sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(...where.params, limit, offset) as AuthorizationAuditRow[];
  return { events, total: totalRow.count, limit, offset };
}

export function auditStats(db: Database.Database, now = Date.now()): AuthorizationAuditStats {
  const byOutcome: Record<AuthorizationAuditOutcome, number> = { granted: 0, denied: 0, connected: 0, disconnected: 0 };
  const rows = db.prepare('SELECT outcome, COUNT(*) AS count FROM authorization_audit GROUP BY outcome').all() as {
    outcome: string;
    count: number;
  }[];
  let total = 0;
  for (const row of rows) {
    total += row.count;
    if (OUTCOME_SET.has(row.outcome)) byOutcome[row.outcome as AuthorizationAuditOutcome] = row.count;
  }
  const last = db.prepare('SELECT MAX(occurred_at) AS lastAt FROM authorization_audit').get() as { lastAt: number | null };
  const recent = db.prepare('SELECT COUNT(*) AS count FROM authorization_audit WHERE occurred_at >= ?').get(now - DAY_MS) as {
    count: number;
  };
  const capabilities = (
    db.prepare('SELECT DISTINCT capability FROM authorization_audit ORDER BY capability LIMIT 100').all() as { capability: string }[]
  ).map((row) => row.capability);
  return { total, last24h: recent.count, lastAt: last.lastAt ?? null, byOutcome, capabilities };
}
