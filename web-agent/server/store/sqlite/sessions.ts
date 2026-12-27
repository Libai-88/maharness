/** server/store/sqlite/sessions.ts —— 会话与消息聚合根的 SQL（ADR 0007 / v4 C2） */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

import type { Message, Session } from '../../../kernel/types';
import type { SessionCursor } from '../../session-cursor';
import type { MessageCursor } from '../../message-cursor';
import type { SessionPort } from '../ports';
import { mapMessageRow, queryMessagePage, type SessionMessagePage } from './message-page';
import { sessionByIdQuery, sessionCountQuery, sessionLastMessageQuery, sessionListQuery } from './session-query';
import { deleteRunDetailRows } from './schema-maintenance';
import {
  ensureSessionSearchIndex,
  indexMessage,
  indexSessionTitle,
  removeSessionMessageDocs,
  removeSessionSearchDocs,
  searchSessionDocs,
  type SessionSearchHit,
} from './session-search';

export interface SessionRepoDeps {
  /** 删除前必须确认会话没有活动 Run（判定留在 Store，仓库不解释运行态） */
  assertIdle(sessionId: string): void;
}

export interface SessionCursorPage {
  sessions: Session[];
  hasMore: boolean;
}

export type { SessionMessagePage };

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function mapSessionRow(r: Record<string, unknown>): Session {
  return {
    id: r.id as string,
    title: r.title as string,
    model: r.model as string,
    provider: (r.provider as string) ?? '',
    mode: (r.mode as string) ?? 'normal',
    agentMode: (r.agentMode as Session['agentMode']) ?? 'standard',
    planPending: (r.planPending as number) ?? 0,
    role: (r.role as string) || undefined,
    tenantId: (r.tenantId as string) ?? 'default',
    workspace: (r.workspace as string | null) ?? undefined,
    workspaceId: (r.workspaceId as string | null) ?? undefined,
    archived: (r.archived as number) ?? 0,
    pinned: (r.pinned as number) ?? 0,
    createdAt: r.createdAt as number,
    updatedAt: r.updatedAt as number,
    lastMsg: (r.lastMsg as string) ?? '',
    lastRole: (r.lastRole as 'user' | 'assistant' | undefined) ?? undefined,
    parentSessionId: optStr(r.parentSessionId),
    branchRootId: optStr(r.branchRootId),
    forkMessageId: optStr(r.forkMessageId),
    forkIndex: typeof r.forkIndex === 'number' ? r.forkIndex : undefined,
  };
}

export class SqliteSessionRepo implements SessionPort {
  constructor(
    private readonly db: Database.Database,
    private readonly deps: SessionRepoDeps,
  ) {
    ensureSessionSearchIndex(db);
  }

  /** 列表基表查询后只对当前页补水，避免每个会话执行两条相关子查询。 */
  private hydrateLastMessages(sessions: Session[]): Session[] {
    if (sessions.length === 0) return sessions;
    const byId = new Map(sessions.map((session) => [session.id, session]));
    for (let index = 0; index < sessions.length; index += 400) {
      const query = sessionLastMessageQuery(sessions.slice(index, index + 400).map((session) => session.id));
      if (!query) continue;
      const rows = this.db.prepare(query.sql).all(...query.params) as Array<{
        sessionId: string;
        lastMsg: string;
        lastRole: 'user' | 'assistant';
      }>;
      for (const row of rows) {
        const session = byId.get(row.sessionId);
        if (!session) continue;
        session.lastMsg = row.lastMsg;
        session.lastRole = row.lastRole;
      }
    }
    return sessions;
  }

  countSessions(tenantId = 'default'): number {
    const query = sessionCountQuery(tenantId);
    return (this.db.prepare(query.sql).get(...query.params) as { n: number }).n;
  }

  countSessionsScoped(tenantId = 'default', workspaceId?: string): number {
    const query = sessionCountQuery(tenantId, workspaceId);
    return (this.db.prepare(query.sql).get(...query.params) as { n: number }).n;
  }

  searchSessions(query: string, tenantId = 'default', workspaceId?: string, limit = 20, includeArchived = false): SessionSearchHit[] {
    return searchSessionDocs(this.db, query, tenantId, workspaceId, limit, includeArchived);
  }

  clearMessageSearch(sessionId: string): void {
    removeSessionMessageDocs(this.db, sessionId);
  }

  listSessions(tenantId = 'default'): Session[] {
    return this.listSessionsPage(tenantId);
  }

  /** 分页查询：侧栏首屏只取一页，避免会话多时全量返回 + 每行两条相关子查询。 */
  listSessionsPage(tenantId = 'default', limit?: number, offset = 0, workspaceId?: string): Session[] {
    const query = sessionListQuery({ tenantId, workspaceId, limit, offset });
    const rows = this.db
      .prepare(query.sql)
      .all(...query.params)
      .map((row) => mapSessionRow(row as Record<string, unknown>));
    return this.hydrateLastMessages(rows);
  }

  /** 游标分页：多取一条判断 hasMore，调用方只保留 limit 条。 */
  listSessionsCursorPage(tenantId = 'default', limit = 50, workspaceId?: string, cursor?: SessionCursor): SessionCursorPage {
    const query = sessionListQuery({ tenantId, workspaceId, limit: limit + 1, cursor });
    const rows = this.db
      .prepare(query.sql)
      .all(...query.params)
      .map((row) => mapSessionRow(row as Record<string, unknown>));
    const page = this.hydrateLastMessages(rows.slice(0, limit));
    return { sessions: page, hasMore: rows.length > limit };
  }

  getSession(id: string, tenantId?: string): Session | undefined {
    const query = sessionByIdQuery(id, tenantId);
    const row = this.db.prepare(query.sql).get(...query.params) as Record<string, unknown> | undefined;
    return row ? this.hydrateLastMessages([mapSessionRow(row)])[0] : undefined;
  }

  createSession(
    model: string,
    provider = '',
    tenantId = 'default',
    workspace?: string,
    workspaceId?: string,
    agentMode: Session['agentMode'] = 'standard',
  ): Session {
    const s: Session = {
      id: randomUUID(),
      title: '新会话',
      model,
      provider,
      mode: 'normal',
      agentMode,
      planPending: 0,
      archived: 0,
      pinned: 0,
      tenantId,
      workspace,
      workspaceId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const create = this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO sessions (id, title, model, provider, mode, agent_mode, plan_pending, archived, pinned, tenant_id, created_at, updated_at, workspace, workspace_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          s.id,
          s.title,
          s.model,
          s.provider,
          s.mode,
          s.agentMode ?? 'standard',
          s.planPending,
          s.archived,
          s.pinned,
          tenantId,
          s.createdAt,
          s.updatedAt,
          workspace ?? null,
          workspaceId ?? null,
        );
      indexSessionTitle(this.db, { id: s.id, title: s.title, tenantId, workspaceId });
    });
    create();
    return s;
  }

  updateSession(
    id: string,
    patch: Partial<Pick<Session, 'title' | 'model' | 'provider' | 'mode' | 'agentMode' | 'planPending' | 'role' | 'archived' | 'pinned'>>,
  ): void {
    const query = sessionByIdQuery(id);
    const row = this.db.prepare(query.sql).get(...query.params) as Record<string, unknown> | undefined;
    const cur = row ? mapSessionRow(row) : undefined;
    if (!cur) return;
    const write = this.db.transaction(() => {
      this.db
        .prepare(
          'UPDATE sessions SET title = ?, model = ?, provider = ?, mode = ?, agent_mode = ?, plan_pending = ?, role = ?, archived = ?, pinned = ?, updated_at = ? WHERE id = ?',
        )
        .run(
          patch.title ?? cur.title,
          patch.model ?? cur.model,
          patch.provider ?? cur.provider,
          patch.mode ?? cur.mode,
          patch.agentMode ?? cur.agentMode ?? 'standard',
          patch.planPending ?? cur.planPending,
          // role 允许显式清空（'' = 交回主代理）：不能用 ??（空串是合法值）
          patch.role !== undefined ? patch.role : (cur.role ?? ''),
          patch.archived ?? cur.archived,
          patch.pinned ?? cur.pinned,
          Date.now(),
          id,
        );
      if (patch.title !== undefined && patch.title !== cur.title) {
        indexSessionTitle(this.db, {
          id,
          title: patch.title,
          tenantId: cur.tenantId ?? 'default',
          workspaceId: cur.workspaceId,
        });
      }
    });
    write();
  }
  touchSession(id: string): void {
    this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  }

  setSessionLineage(
    id: string,
    lineage: { parentSessionId?: string; branchRootId?: string; forkMessageId?: string; forkIndex?: number },
  ): void {
    this.db
      .prepare('UPDATE sessions SET parent_session_id = ?, branch_root_id = ?, fork_message_id = ?, fork_index = ? WHERE id = ?')
      .run(lineage.parentSessionId ?? null, lineage.branchRootId ?? null, lineage.forkMessageId ?? null, lineage.forkIndex ?? null, id);
  }

  deleteSessions(ids: string[], tenantId?: string): number {
    if (ids.length === 0) return 0;
    const allowedTenant = tenantId ? this.db.prepare('SELECT 1 AS ok FROM sessions WHERE id = ? AND tenant_id = ?') : undefined;
    const allowed = allowedTenant ? ids.filter((id) => Boolean(allowedTenant.get(id, tenantId))) : ids;
    if (allowed.length === 0) return 0;
    const selRunIds = this.db.prepare('SELECT id FROM runs_v2 WHERE session_id=?');
    const delRuns = this.db.prepare('DELETE FROM runs_v2 WHERE session_id=?');
    const delMsg = this.db.prepare('DELETE FROM messages WHERE session_id = ?');
    const delCp = this.db.prepare('DELETE FROM agent_checkpoints WHERE session_id = ?');
    const delApprovals = this.db.prepare('DELETE FROM approval_requests WHERE session_id = ?');
    const delRecovery = this.db.prepare('DELETE FROM scheduled_recovery_jobs_v3 WHERE session_id = ?');
    const delSess = this.db.prepare('DELETE FROM sessions WHERE id = ?');
    const tx = this.db.transaction((list: string[]) => {
      for (const id of list) this.deps.assertIdle(id);
      for (const id of list) {
        const runs = selRunIds.all(id) as { id: string }[];
        deleteRunDetailRows(
          this.db,
          runs.map((run) => run.id),
        );
        // automation_occurrences_v3 是独立审计：保留原 run_id，让历史用 runMissing 表示运行已删。
        delRuns.run(id);
        removeSessionSearchDocs(this.db, id);
        delMsg.run(id);
        delCp.run(id);
        delApprovals.run(id);
        delRecovery.run(id);
        delSess.run(id);
      }
    });
    tx(allowed);
    return allowed.length;
  }

  listMessages(sessionId: string): Message[] {
    const rows = this.db
      // rowid 次排序：同毫秒消息顺序固定，保证历史字节一致（L3 前缀缓存依赖前缀稳定）
      .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map(mapMessageRow);
  }

  /**
   * 最近一页消息。页首强制扩到所属 user 消息，保证 replayMessages 不会把一个
   * assistant 气泡切在两页；因此一页可能略多于 limit。
   */
  listMessagesPage(sessionId: string, limit = 200, before?: MessageCursor): SessionMessagePage {
    return queryMessagePage(this.db, sessionId, limit, before);
  }

  replaceMessages(sessionId: string, messages: Omit<Message, 'id' | 'createdAt' | 'sessionId'>[]): void {
    const replace = this.db.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      removeSessionMessageDocs(this.db, sessionId);
      for (const message of messages) this.addMessage({ ...message, sessionId });
    });
    replace();
  }

  addMessage(m: Omit<Message, 'id' | 'createdAt'>): Message {
    const msg: Message = { ...m, id: randomUUID(), createdAt: Date.now() };
    const write = this.db.transaction(() => {
      this.db
        .prepare(`INSERT INTO messages (id, session_id, role, content, reasoning, tool_calls, tool_call_id, tokens_in, tokens_out, cost, trace_id, task_verification, view_json, images_json, created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          msg.id,
          msg.sessionId,
          msg.role,
          msg.content,
          msg.reasoning ?? null,
          msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
          msg.toolCallId ?? null,
          msg.tokensIn ?? 0,
          msg.tokensOut ?? 0,
          msg.cost ?? 0,
          msg.traceId ?? null,
          msg.taskVerification ? JSON.stringify(msg.taskVerification) : null,
          msg.view !== undefined ? JSON.stringify(msg.view) : null,
          msg.images?.length ? JSON.stringify(msg.images) : null,
          msg.createdAt,
        );
      indexMessage(this.db, { id: msg.id, sessionId: msg.sessionId, role: msg.role, content: msg.content });
    });
    write();
    return msg;
  }

  updateMessageContent(id: string, content: string): void {
    const write = this.db.transaction(() => {
      this.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, id);
      const row = this.db.prepare('SELECT session_id AS sessionId, role FROM messages WHERE id = ?').get(id) as
        | { sessionId: string; role: string }
        | undefined;
      if (row) indexMessage(this.db, { id, sessionId: row.sessionId, role: row.role, content });
    });
    write();
  }

  /** 消息结算回填：assistant 消息先入库保证历史字节一致，run 结束后再补 tokens/cost/reasoning */
  updateMessageStats(
    id: string,
    patch: { reasoning?: string; tokensIn?: number; tokensOut?: number; cost?: number; traceId?: string },
  ): void {
    this.db
      .prepare('UPDATE messages SET reasoning=?, tokens_in=?, tokens_out=?, cost=?, trace_id=? WHERE id=?')
      .run(patch.reasoning ?? null, patch.tokensIn ?? 0, patch.tokensOut ?? 0, patch.cost ?? 0, patch.traceId ?? null, id);
  }
}
