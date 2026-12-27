// server/store/cards-repo.ts —— 交互卡片持久化（元数据与结果；绝不保存密钥值）。
import type Database from 'better-sqlite3';

export type CardStatus = 'pending' | 'answered' | 'submitted' | 'approved' | 'rejected' | 'executed' | 'expired' | 'cancelled' | 'failed';

export interface CardRow {
  id: string;
  tenantId: string;
  kind: 'question' | 'secret' | 'approval';
  status: CardStatus;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  idempotencyKey?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
}

export interface NewCardRow {
  id: string;
  tenantId: string;
  kind: CardRow['kind'];
  status?: CardStatus;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface CardListFilter {
  tenantId: string;
  sessionId?: string;
  codingSessionId?: string;
  kind?: CardRow['kind'];
  statuses?: CardStatus[];
  since?: number;
  until?: number;
  before?: number;
  q?: string;
  limit?: number;
}

interface RawCard {
  id: string;
  tenant_id: string;
  kind: CardRow['kind'];
  status: CardStatus;
  title: string;
  body: string | null;
  payload_json: string;
  result_json: string | null;
  error: string | null;
  session_id: string | null;
  run_id: string | null;
  coding_session_id: string | null;
  idempotency_key: string | null;
  created_at: number;
  expires_at: number;
  resolved_at: number | null;
}

function parseJson(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function toRow(raw: RawCard): CardRow {
  return {
    id: raw.id,
    tenantId: raw.tenant_id,
    kind: raw.kind,
    status: raw.status,
    title: raw.title,
    ...(raw.body ? { body: raw.body } : {}),
    payload: parseJson(raw.payload_json) ?? {},
    ...(parseJson(raw.result_json) ? { result: parseJson(raw.result_json) } : {}),
    ...(raw.error ? { error: raw.error } : {}),
    ...(raw.session_id ? { sessionId: raw.session_id } : {}),
    ...(raw.run_id ? { runId: raw.run_id } : {}),
    ...(raw.coding_session_id ? { codingSessionId: raw.coding_session_id } : {}),
    ...(raw.idempotency_key ? { idempotencyKey: raw.idempotency_key } : {}),
    createdAt: raw.created_at,
    expiresAt: raw.expires_at,
    ...(raw.resolved_at ? { resolvedAt: raw.resolved_at } : {}),
  };
}

export class CardsRepository {
  constructor(private readonly db: Database.Database) {
    this.expireStale();
  }

  insert(input: NewCardRow): CardRow {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO cards
         (id, tenant_id, kind, status, title, body, payload_json, session_id, run_id, coding_session_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.tenantId,
        input.kind,
        input.status ?? 'pending',
        input.title,
        input.body ?? null,
        JSON.stringify(input.payload ?? {}),
        input.sessionId ?? null,
        input.runId ?? null,
        input.codingSessionId ?? null,
        input.createdAt,
        input.expiresAt,
      );
    const row = this.get(input.id);
    if (!row) throw new Error('卡片写入失败');
    return row;
  }

  get(id: string): CardRow | undefined {
    const raw = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as RawCard | undefined;
    return raw ? toRow(raw) : undefined;
  }

  private whereOf(filter: CardListFilter): { sql: string; params: unknown[] } {
    const where: string[] = ['tenant_id = ?'];
    const params: unknown[] = [filter.tenantId];
    if (filter.sessionId) {
      where.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.codingSessionId) {
      where.push('coding_session_id = ?');
      params.push(filter.codingSessionId);
    }
    if (filter.kind) {
      where.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.statuses?.length) {
      where.push(`status IN (${filter.statuses.map(() => '?').join(',')})`);
      params.push(...filter.statuses);
    }
    if (filter.since) {
      where.push('created_at >= ?');
      params.push(filter.since);
    }
    if (filter.before) {
      where.push('created_at < ?');
      params.push(filter.before);
    }
    if (filter.q?.trim()) {
      const pattern = `%${filter.q.trim().replace(/[\\%_]/g, '\\$&')}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR COALESCE(body, '') LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
    return { sql: where.join(' AND '), params };
  }

  list(filter: CardListFilter): CardRow[] {
    const { sql, params } = this.whereOf(filter);
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 100)));
    const rows = this.db.prepare(`SELECT * FROM cards WHERE ${sql} ORDER BY created_at DESC LIMIT ${limit}`).all(...params) as RawCard[];
    return rows.map(toRow);
  }

  count(filter: Omit<CardListFilter, 'limit'>): number {
    const { sql, params } = this.whereOf(filter);
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM cards WHERE ${sql}`).get(...params) as { n: number };
    return Number(row.n);
  }

  statusCounts(tenantId: string): Record<string, number> {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM cards WHERE tenant_id = ? GROUP BY status').all(tenantId) as Array<{
      status: string;
      n: number;
    }>;
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = Number(r.n);
    return out;
  }

  /** 只清理非 pending 的终态历史卡片；绝不删除待处理卡片。 */
  pruneTerminal(tenantId: string, olderThanDays: number, now = Date.now()): { pruned: number; cutoff: number } {
    const days = Math.max(0, Math.min(3650, Math.floor(olderThanDays)));
    const cutoff = now - days * 86_400_000;
    const info = this.db
      .prepare("DELETE FROM cards WHERE tenant_id = ? AND status != 'pending' AND COALESCE(resolved_at, created_at) < ?")
      .run(tenantId, cutoff);
    return { pruned: Number(info.changes), cutoff };
  }

  /** 只允许 pending → 终态；返回是否实际迁移（并发时只有一个调用成功）。 */
  settle(
    id: string,
    status: CardStatus,
    result?: Record<string, unknown>,
    error?: string,
    idempotencyKey?: string,
    resolvedAt = Date.now(),
  ): boolean {
    const info = this.db
      .prepare(
        `UPDATE cards SET status = ?, result_json = ?, error = ?, idempotency_key = COALESCE(?, idempotency_key), resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, result ? JSON.stringify(result) : null, error ?? null, idempotencyKey ?? null, resolvedAt, id);
    return info.changes > 0;
  }

  /** 核心卡片经总线落定后补记首个幂等键（用于网络重试返回同一结果）。 */
  recordIdempotencyKey(id: string, key?: string): void {
    if (!key) return;
    this.db.prepare('UPDATE cards SET idempotency_key = COALESCE(idempotency_key, ?) WHERE id = ?').run(key, id);
  }

  /** 审批后执行结果回写（approved/rejected → executed/failed）；不改动幂等键。 */
  finalize(id: string, status: CardStatus, result?: Record<string, unknown>, error?: string): boolean {
    const info = this.db
      .prepare(
        `UPDATE cards SET status = ?, result_json = COALESCE(?, result_json), error = COALESCE(?, error), resolved_at = COALESCE(resolved_at, ?)
         WHERE id = ? AND status IN ('approved', 'rejected')`,
      )
      .run(status, result ? JSON.stringify(result) : null, error ?? null, Date.now(), id);
    return info.changes > 0;
  }

  /** 进程重启：内存等待者已丢失，所有遗留 pending 标为过期。 */
  expireAllPending(reason = '卡片已失效（服务已重启）'): number {
    const info = this.db
      .prepare("UPDATE cards SET status = 'expired', error = ?, resolved_at = ? WHERE status = 'pending'")
      .run(reason, Date.now());
    return info.changes;
  }

  /** 把崩溃/重启遗留的 pending 卡片标为过期，避免工作台永久显示“等待中”。 */
  expireStale(now = Date.now()): number {
    const info = this.db
      .prepare(
        "UPDATE cards SET status = 'expired', error = COALESCE(error, '卡片已超时过期'), resolved_at = ? WHERE status = 'pending' AND expires_at <= ?",
      )
      .run(now, now);
    return info.changes;
  }
}
