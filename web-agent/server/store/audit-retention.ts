// server/store/audit-retention.ts —— 授权审计保留策略（对标 Langfuse data retention settings：按天数 + 最大条数双阈值，预览/执行/热更新）。
import type Database from 'better-sqlite3';

export interface AuditRetentionPolicy {
  /** 保留天数：0 表示不按时间清理，仅按 maxRows 上限保留；默认 90 天。 */
  retentionDays: number;
  /** 最大保留行数（1000–100000），超出时按 id 从新到旧保留。 */
  maxRows: number;
}

export interface AuditRetentionPreview {
  totalBefore: number;
  byAge: number;
  byOverflow: number;
  totalToDelete: number;
  remainingAfter: number;
}

export const DEFAULT_AUDIT_RETENTION: AuditRetentionPolicy = { retentionDays: 90, maxRows: 10000 };
const DAY_MS = 86_400_000;

let activePolicy: AuditRetentionPolicy = { ...DEFAULT_AUDIT_RETENTION };

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function sanitizeAuditRetention(raw: Partial<AuditRetentionPolicy> | null | undefined): AuditRetentionPolicy {
  const src = raw ?? {};
  return {
    retentionDays: clampInt(src.retentionDays, DEFAULT_AUDIT_RETENTION.retentionDays, 0, 3650),
    maxRows: clampInt(src.maxRows, DEFAULT_AUDIT_RETENTION.maxRows, 1000, 100000),
  };
}

export function getAuditRetentionPolicy(): AuditRetentionPolicy {
  return { ...activePolicy };
}

export function configureAuditRetention(policy: Partial<AuditRetentionPolicy>): AuditRetentionPolicy {
  activePolicy = sanitizeAuditRetention(policy);
  return getAuditRetentionPolicy();
}

function cutoffOf(policy: AuditRetentionPolicy, now: number): number {
  return policy.retentionDays > 0 ? now - policy.retentionDays * DAY_MS : -1;
}

function countSql(db: Database.Database, where = '', params: unknown[] = []): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM authorization_audit ${where}`).get(...params) as { n: number };
  return Number(row.n);
}

/** 只读预览：按「先删超龄、再保留最新 maxRows 条」的精确顺序计算各阶段删除量。 */
export function previewAuditRetention(db: Database.Database, policy: AuditRetentionPolicy, now = Date.now()): AuditRetentionPreview {
  const clean = sanitizeAuditRetention(policy);
  const cutoff = cutoffOf(clean, now);
  const totalBefore = countSql(db);
  const eligible = countSql(db, 'WHERE occurred_at >= ?', [cutoff]);
  const byAge = totalBefore - eligible;
  const byOverflow = Math.max(0, eligible - clean.maxRows);
  return {
    totalBefore,
    byAge,
    byOverflow,
    totalToDelete: totalBefore - Math.min(eligible, clean.maxRows),
    remainingAfter: Math.min(eligible, clean.maxRows),
  };
}

/** 执行清理（须在事务内调用或由调用方包裹事务）：先删超龄，再按 maxRows 截断。 */
export function applyAuditRetentionDeletes(db: Database.Database, policy: AuditRetentionPolicy, now = Date.now()): number {
  const clean = sanitizeAuditRetention(policy);
  const before = countSql(db);
  if (clean.retentionDays > 0) {
    db.prepare('DELETE FROM authorization_audit WHERE occurred_at < ?').run(cutoffOf(clean, now));
  }
  db.prepare('DELETE FROM authorization_audit WHERE id NOT IN (SELECT id FROM authorization_audit ORDER BY id DESC LIMIT ?)').run(
    clean.maxRows,
  );
  return before - countSql(db);
}
