/** server/store/sqlite/approvals-repo.ts —— 审批请求持久化与孤儿审批过期仓储（ADR 0007） */
import type Database from 'better-sqlite3';

export class SqliteApprovalRepo {
  constructor(private readonly db: Database.Database) {}

  saveApprovalRequest(input: {
    id: string;
    sessionId?: string;
    tenantId: string;
    name: string;
    summary: string;
    args?: unknown;
    createdAt: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(`INSERT INTO approval_requests
      (id, session_id, tenant_id, name, summary, args, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        session_id=excluded.session_id, tenant_id=excluded.tenant_id, name=excluded.name,
        summary=excluded.summary, args=excluded.args, created_at=excluded.created_at, expires_at=excluded.expires_at`)
      .run(
        input.id,
        input.sessionId ?? null,
        input.tenantId,
        input.name,
        input.summary,
        input.args === undefined ? null : JSON.stringify(input.args),
        input.createdAt,
        input.expiresAt,
      );
  }

  decideApprovalRequest(id: string, decision: 'approved' | 'rejected' | 'expired' | 'withdrawn', reason?: string): void {
    this.db
      .prepare('UPDATE approval_requests SET decided_at = ?, decision = ?, reason = ? WHERE id = ?')
      .run(Date.now(), decision, reason ?? null, id);
  }

  /** 进程启动时调用：内存审批板重启后未决项标记 expired:restart 并返回会话归属供 resume。 */
  expireOrphanedApprovalRequests(now = Date.now()): { id: string; sessionId: string; tenantId: string }[] {
    const rows = this.db
      .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId
      FROM approval_requests WHERE decided_at IS NULL AND session_id IS NOT NULL`)
      .all() as {
      id: string;
      sessionId: string;
      tenantId: string;
    }[];
    if (!rows.length) return [];
    const update = this.db.prepare(
      'UPDATE approval_requests SET decided_at = ?, decision = ?, reason = ? WHERE id = ? AND decided_at IS NULL',
    );
    const tx = this.db.transaction((items: typeof rows) => {
      for (const item of items) update.run(now, 'expired', 'restart', item.id);
    });
    tx(rows);
    return rows;
  }

  listApprovalRequests(
    tenantId: string,
    sessionId?: string,
  ): {
    id: string;
    sessionId?: string | null;
    tenantId: string;
    name: string;
    summary: string;
    createdAt: number;
    expiresAt: number;
    decidedAt?: number | null;
    decision?: string | null;
    reason?: string | null;
  }[] {
    const rows = sessionId
      ? this.db
          .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId, name, summary,
          created_at AS createdAt, expires_at AS expiresAt, decided_at AS decidedAt, decision, reason
          FROM approval_requests WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 100`)
          .all(tenantId, sessionId)
      : this.db
          .prepare(`SELECT id, session_id AS sessionId, tenant_id AS tenantId, name, summary,
          created_at AS createdAt, expires_at AS expiresAt, decided_at AS decidedAt, decision, reason
          FROM approval_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`)
          .all(tenantId);
    return rows as {
      id: string;
      sessionId?: string | null;
      tenantId: string;
      name: string;
      summary: string;
      createdAt: number;
      expiresAt: number;
      decidedAt?: number | null;
      decision?: string | null;
      reason?: string | null;
    }[];
  }
}
