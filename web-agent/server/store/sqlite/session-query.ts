/**
 * server/store/sqlite/session-query.ts —— 会话列表 SQL 的唯一构造处。
 *
 * 仓储与索引查询计划测试共用这里的 SQL，避免测试复制一份后与线上查询漂移。
 */
import type { SessionCursor } from '../../session-cursor';

export interface SessionListQueryOptions {
  tenantId: string;
  workspaceId?: string;
  limit?: number;
  offset?: number;
  cursor?: SessionCursor;
}

export interface SessionListSql {
  sql: string;
  params: Array<string | number>;
}

const SESSION_SELECT = `SELECT s.id, s.title, s.model, s.provider, s.mode, s.agent_mode AS agentMode, s.plan_pending AS planPending, s.role, s.tenant_id AS tenantId,
                       s.workspace, s.workspace_id AS workspaceId, s.archived, s.pinned, s.created_at AS createdAt, s.updated_at AS updatedAt,
                       s.parent_session_id AS parentSessionId, s.branch_root_id AS branchRootId, s.fork_message_id AS forkMessageId, s.fork_index AS forkIndex
                FROM sessions s`;

const LAST_MESSAGE_FILTER = `m.role IN ('user','assistant')
  AND m.content IS NOT NULL AND m.content <> ''
  AND (m.tool_calls IS NULL OR m.tool_calls = '' OR m.tool_calls = '[]')`;

/** 当前页每个会话的最后一条可见消息；只在仓储补水时执行，避免列表 SQL 逐行相关子查询。 */
export function sessionLastMessageQuery(sessionIds: string[]): SessionListSql | null {
  if (sessionIds.length === 0) return null;
  const marks = sessionIds.map(() => '?').join(',');
  return {
    sql: `SELECT sessionId, lastMsg, lastRole FROM (
            SELECT m.session_id AS sessionId,
                   SUBSTR(m.content, 1, 120) AS lastMsg,
                   m.role AS lastRole,
                   ROW_NUMBER() OVER (PARTITION BY m.session_id ORDER BY m.created_at DESC, m.rowid DESC) AS rn
            FROM messages m
            WHERE m.session_id IN (${marks}) AND ${LAST_MESSAGE_FILTER}
          ) WHERE rn = 1`,
    params: sessionIds,
  };
}

export function sessionListQuery(options: SessionListQueryOptions): SessionListSql {
  const where = ['s.tenant_id = ?'];
  const params: Array<string | number> = [options.tenantId];
  if (options.workspaceId !== undefined) {
    where.push('s.workspace_id = ?');
    params.push(options.workspaceId);
  }
  if (options.cursor) {
    where.push(`(
      s.pinned < ?
      OR (s.pinned = ? AND s.updated_at < ?)
      OR (s.pinned = ? AND s.updated_at = ? AND s.id < ?)
    )`);
    params.push(options.cursor.p, options.cursor.p, options.cursor.u, options.cursor.p, options.cursor.u, options.cursor.id);
  }
  let sql = `${SESSION_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.pinned DESC, s.updated_at DESC, s.id DESC`;
  if (options.limit !== undefined) {
    sql += ' LIMIT ?';
    params.push(options.limit);
    if (options.offset !== undefined && options.offset > 0) {
      sql += ' OFFSET ?';
      params.push(options.offset);
    }
  }
  return { sql, params };
}

export function sessionCountQuery(tenantId: string, workspaceId?: string): SessionListSql {
  const where = ['tenant_id = ?'];
  const params: Array<string | number> = [tenantId];
  if (workspaceId !== undefined) {
    where.push('workspace_id = ?');
    params.push(workspaceId);
  }
  return { sql: `SELECT COUNT(*) AS n FROM sessions WHERE ${where.join(' AND ')}`, params };
}

/** 单会话详情：只查 sessions 基表，最后一条消息由仓储统一补水。 */
export function sessionByIdQuery(id: string, tenantId?: string): SessionListSql {
  const where = tenantId ? 's.id = ? AND s.tenant_id = ?' : 's.id = ?';
  return {
    sql: `${SESSION_SELECT} WHERE ${where}`,
    params: tenantId ? [id, tenantId] : [id],
  };
}
