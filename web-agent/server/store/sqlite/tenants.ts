/** server/store/sqlite/tenants.ts —— 租户配额与用量聚合的 SQL（ADR 0007 / v4 C2） */
import type Database from 'better-sqlite3';

export interface TenantRow {
  id: string;
  name: string;
  maxSessions: number;
  maxActiveRuns: number;
  maxCostUsd: number;
  maxStorageBytes: number;
  maxToolCallsPerMinute: number;
  createdAt: number;
}

export interface TenantQuotaPatch {
  maxSessions?: number;
  maxActiveRuns?: number;
  maxCostUsd?: number;
  maxStorageBytes?: number;
  maxToolCallsPerMinute?: number;
}

export class SqliteTenantRepo {
  constructor(private readonly db: Database.Database) {}

  getTenant(id: string): TenantRow | undefined {
    return this.db
      .prepare(
        'SELECT id, name, max_sessions AS maxSessions, max_active_runs AS maxActiveRuns, max_cost_usd AS maxCostUsd, max_storage_bytes AS maxStorageBytes, max_tool_calls_per_minute AS maxToolCallsPerMinute, created_at AS createdAt FROM tenants WHERE id = ?',
      )
      .get(id) as TenantRow | undefined;
  }

  /** 每会话用量聚合（SQL 下推，避免逐会话 listMessages 拉全量 content） */
  aggregateSessions(
    tenantId = 'default',
  ): { sessionId: string; tokensIn: number; tokensOut: number; cost: number; messages: number; truncations: number; chars: number }[] {
    return this.db
      .prepare(`SELECT m.session_id AS sessionId,
                  COALESCE(SUM(m.tokens_in), 0) AS tokensIn,
                  COALESCE(SUM(m.tokens_out), 0) AS tokensOut,
                  COALESCE(SUM(m.cost), 0) AS cost,
                  COUNT(*) AS messages,
                  COALESCE(SUM(CASE WHEN m.role = 'system' AND m.content LIKE '%上下文管理%' THEN 1 ELSE 0 END), 0) AS truncations,
                  COALESCE(SUM(LENGTH(COALESCE(m.content, ''))), 0) AS chars
                FROM messages m JOIN sessions s ON s.id = m.session_id
                WHERE s.tenant_id = ? GROUP BY m.session_id`)
      .all(tenantId) as {
      sessionId: string;
      tokensIn: number;
      tokensOut: number;
      cost: number;
      messages: number;
      truncations: number;
      chars: number;
    }[];
  }

  listTenants(): TenantRow[] {
    return this.db
      .prepare(
        'SELECT id, name, max_sessions AS maxSessions, max_active_runs AS maxActiveRuns, max_cost_usd AS maxCostUsd, max_storage_bytes AS maxStorageBytes, max_tool_calls_per_minute AS maxToolCallsPerMinute, created_at AS createdAt FROM tenants ORDER BY created_at ASC, id ASC',
      )
      .all() as TenantRow[];
  }

  hasTenant(id: string): boolean {
    return !!this.db.prepare('SELECT 1 AS x FROM tenants WHERE id = ?').get(id);
  }

  createTenant(
    id: string,
    name: string,
    maxSessions = 0,
    maxActiveRuns = 0,
    maxCostUsd = 0,
    maxStorageBytes = 0,
    maxToolCallsPerMinute = 0,
  ): TenantRow {
    const safeId = String(id ?? '').trim();
    const safeName = String(name ?? '').trim() || safeId;
    if (!safeId) throw new Error('租户 id 不能为空');
    const limit = Math.max(0, Math.min(100_000, Math.trunc(Number(maxSessions) || 0)));
    const runLimit = Math.max(0, Math.min(1_000, Math.trunc(Number(maxActiveRuns) || 0)));
    const costLimit = Math.max(0, Math.min(1_000_000_000, Number(maxCostUsd) || 0));
    const storageLimit = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(maxStorageBytes) || 0)));
    const toolLimit = Math.max(0, Math.min(1_000_000, Math.trunc(Number(maxToolCallsPerMinute) || 0)));
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO tenants (id, name, max_sessions, max_active_runs, max_cost_usd, max_storage_bytes, max_tool_calls_per_minute, created_at) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(safeId, safeName, limit, runLimit, costLimit, storageLimit, toolLimit, now);
    return {
      id: safeId,
      name: safeName,
      maxSessions: limit,
      maxActiveRuns: runLimit,
      maxCostUsd: costLimit,
      maxStorageBytes: storageLimit,
      maxToolCallsPerMinute: toolLimit,
      createdAt: now,
    };
  }

  updateTenantQuotas(id: string, patch: TenantQuotaPatch): TenantRow | undefined {
    const existing = this.getTenant(id);
    if (!existing) return undefined;
    const sessions =
      patch.maxSessions === undefined ? existing.maxSessions : Math.max(0, Math.min(100_000, Math.trunc(Number(patch.maxSessions) || 0)));
    const runs =
      patch.maxActiveRuns === undefined
        ? existing.maxActiveRuns
        : Math.max(0, Math.min(1_000, Math.trunc(Number(patch.maxActiveRuns) || 0)));
    const cost = patch.maxCostUsd === undefined ? existing.maxCostUsd : Math.max(0, Math.min(1_000_000_000, Number(patch.maxCostUsd) || 0));
    const storage =
      patch.maxStorageBytes === undefined
        ? existing.maxStorageBytes
        : Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(patch.maxStorageBytes) || 0)));
    const tools =
      patch.maxToolCallsPerMinute === undefined
        ? existing.maxToolCallsPerMinute
        : Math.max(0, Math.min(1_000_000, Math.trunc(Number(patch.maxToolCallsPerMinute) || 0)));
    this.db
      .prepare(
        'UPDATE tenants SET max_sessions = ?, max_active_runs = ?, max_cost_usd = ?, max_storage_bytes = ?, max_tool_calls_per_minute = ? WHERE id = ?',
      )
      .run(sessions, runs, cost, storage, tools, id);
    return this.getTenant(id);
  }

  statsOverview(tenantId = 'default'): {
    sessions: number;
    messages: number;
    tokensIn: number;
    tokensOut: number;
    cost: number;
    truncations: number;
  } {
    const s = this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE tenant_id = ?').get(tenantId) as { n: number };
    const m = this.db
      .prepare(`SELECT COUNT(*) AS n,
                  COALESCE(SUM(m.tokens_in), 0) AS tokensIn,
                  COALESCE(SUM(m.tokens_out), 0) AS tokensOut,
                  COALESCE(SUM(m.cost), 0) AS cost,
                  COALESCE(SUM(CASE WHEN m.role = 'system' AND m.content LIKE '%上下文管理%' THEN 1 ELSE 0 END), 0) AS truncations
                FROM messages m JOIN sessions s ON s.id = m.session_id
                WHERE s.tenant_id = ?`)
      .get(tenantId) as Record<string, number>;
    return {
      sessions: s.n,
      messages: m.n,
      tokensIn: m.tokensIn,
      tokensOut: m.tokensOut,
      cost: m.cost,
      truncations: m.truncations,
    };
  }
}
