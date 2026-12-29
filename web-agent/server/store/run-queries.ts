import type Database from 'better-sqlite3';
import type { RunEvent, RunRecord, RunStatus } from '../../kernel/run';

export interface RunListOptions {
  rootOnly?: boolean;
  limit?: number;
}

export type RunRootSummary = Pick<RunRecord, 'id' | 'sessionId' | 'parentId' | 'objective' | 'status' | 'origin' | 'updatedAt'>;

/** 按需读取 run 列表：支持只取根任务与显式 limit（钳制 1..500），避免为找 1 条活跃 run 拉 500 条全文。 */
export function listRunRecords(db: Database.Database, tenantId: string, sessionId?: string, options?: RunListOptions): RunRecord[] {
  const rawLimit = options?.limit ?? 500;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 500;
  const params: (string | number)[] = [tenantId];
  if (sessionId) params.push(sessionId);
  params.push(limit);
  const rows = db
    .prepare(
      `SELECT record FROM runs_v2 WHERE tenant_id=? ${sessionId ? 'AND session_id=?' : ''}${
        options?.rootOnly ? ' AND parent_id IS NULL' : ''
      } ORDER BY rowid DESC LIMIT ?`,
    )
    .all(...params) as { record: string }[];
  return rows.map((row) => JSON.parse(row.record));
}

/** 轻量状态点查：直接读 status 索引列，不取也不 JSON.parse 整条 record（SSE drain 判终态用）。 */
export function selectRunStatus(db: Database.Database, id: string, tenantId: string): RunStatus | undefined {
  const row = db.prepare('SELECT status FROM runs_v2 WHERE id=? AND tenant_id=?').get(id, tenantId) as { status: RunStatus } | undefined;
  return row?.status;
}

/** 活跃根任务摘要：命中 status 与活跃部分索引，不读历史任务也不取 answer 字段。 */
export function selectActiveRootSummaries(db: Database.Database, tenantId: string, sessionId?: string): RunRootSummary[] {
  const rows = db
    .prepare(
      `SELECT id, session_id, parent_id, status,
        json_extract(record,'$.objective') AS objective,
        json_extract(record,'$.origin') AS origin,
        json_extract(record,'$.updatedAt') AS updated_at
      FROM runs_v2
      WHERE tenant_id=? AND status IN ('queued','running','waiting_approval','stopping') AND parent_id IS NULL${sessionId ? ' AND session_id=?' : ''}
      LIMIT 50`,
    )
    .all(...(sessionId ? [tenantId, sessionId] : [tenantId])) as {
    id: string;
    session_id: string;
    parent_id: string | null;
    status: RunStatus;
    objective: string;
    origin: RunRecord['origin'];
    updated_at: number;
  }[];
  return rows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    parentId: row.parent_id ?? undefined,
    objective: row.objective,
    status: row.status,
    origin: row.origin ?? undefined,
    updatedAt: row.updated_at,
  }));
}

/** 流式事件落库：纯文本增量只 append 日志并同步内存 updatedAt，不重写 runs_v2 大字段；其余事件走 update。 */
export function appendStreamEvent(
  repo: {
    append: (id: string, type: string, data: Record<string, unknown>) => RunEvent;
    update: (record: RunRecord, patch: Partial<RunRecord>, type?: string, data?: Record<string, unknown>) => RunEvent;
  },
  record: RunRecord,
  type: string,
  data: Record<string, unknown>,
): RunEvent {
  if (type !== 'delta' && type !== 'reasoning') return repo.update(record, {}, type, data);
  const event = repo.append(record.id, type, data);
  record.updatedAt = event.createdAt;
  return event;
}
