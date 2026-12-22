/** server/store/sqlite/message-page.ts —— 长会话消息的一页查询（含工具轮边界补齐）。 */
import type Database from 'better-sqlite3';

import type { LLMRole, Message, ToolCall } from '../../../kernel/types';
import { encodeMessageCursor, type MessageCursor } from '../../message-cursor';

export interface SessionMessagePage {
  messages: Message[];
  hasMore: boolean;
  nextCursor: string | null;
  totalCost: number;
}

type MessageRow = Record<string, unknown>;

export function mapMessageRow(r: MessageRow): Message {
  return {
    id: r.id as string,
    sessionId: r.session_id as string,
    role: r.role as LLMRole,
    content: r.content as string | null,
    reasoning: (r.reasoning as string | null) ?? undefined,
    toolCalls: r.tool_calls ? (JSON.parse(r.tool_calls as string) as ToolCall[]) : undefined,
    toolCallId: (r.tool_call_id as string) ?? undefined,
    tokensIn: r.tokens_in as number,
    tokensOut: r.tokens_out as number,
    cost: r.cost as number,
    traceId: (r.trace_id as string) ?? undefined,
    taskVerification: r.task_verification ? (JSON.parse(r.task_verification as string) as Message['taskVerification']) : undefined,
    view: r.view_json ? (JSON.parse(r.view_json as string) as unknown) : undefined,
    images: r.images_json ? (JSON.parse(r.images_json as string) as string[]) : undefined,
    createdAt: r.created_at as number,
  };
}

function pageRows(db: Database.Database, sessionId: string, limit: number, before?: MessageCursor): MessageRow[] {
  const beforeClause = before ? ' AND (created_at < ? OR (created_at = ? AND rowid < ?))' : '';
  const params: Array<string | number> = [sessionId];
  if (before) params.push(before.t, before.t, before.r);
  return db
    .prepare(
      `SELECT rowid AS seq, * FROM messages
       WHERE session_id = ? AND role IN ('user','assistant','tool')${beforeClause}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(...params, limit + 1) as MessageRow[];
}

/** 页首不是 user 时向前补到该轮 user，保证 assistant/tool 行不被切到两页。 */
function expandToUserBoundary(db: Database.Database, sessionId: string, selected: MessageRow[]): MessageRow[] {
  const oldest = selected.at(-1);
  if (!oldest || oldest.role === 'user') return selected;
  const previousUser = db
    .prepare(
      `SELECT rowid AS seq, * FROM messages
       WHERE session_id = ? AND role = 'user'
         AND (created_at < ? OR (created_at = ? AND rowid < ?))
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(sessionId, oldest.created_at, oldest.created_at, oldest.seq) as MessageRow | undefined;
  if (!previousUser) return selected;
  const between = db
    .prepare(
      `SELECT rowid AS seq, * FROM messages
       WHERE session_id = ? AND role IN ('user','assistant','tool')
         AND (created_at > ? OR (created_at = ? AND rowid >= ?))
         AND (created_at < ? OR (created_at = ? AND rowid < ?))
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(
      sessionId,
      previousUser.created_at,
      previousUser.created_at,
      previousUser.seq,
      oldest.created_at,
      oldest.created_at,
      oldest.seq,
    ) as MessageRow[];
  return [...between, ...selected];
}

function hasEarlierMessages(db: Database.Database, sessionId: string, first: MessageRow): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM messages
       WHERE session_id = ? AND role IN ('user','assistant','tool')
         AND (created_at < ? OR (created_at = ? AND rowid < ?)) LIMIT 1`,
    )
    .get(sessionId, first.created_at, first.created_at, first.seq);
}

function sessionTotalCost(db: Database.Database, sessionId: string): number {
  return Number(
    (db.prepare('SELECT COALESCE(SUM(cost), 0) AS total FROM messages WHERE session_id = ?').get(sessionId) as { total: number }).total,
  );
}

export function queryMessagePage(db: Database.Database, sessionId: string, limit = 200, before?: MessageCursor): SessionMessagePage {
  const pageSize = Math.max(1, Math.min(500, Number.isFinite(limit) ? Math.trunc(limit) : 200));
  const rows = pageRows(db, sessionId, pageSize, before);
  const rawHasMore = rows.length > pageSize;
  const selected = expandToUserBoundary(db, sessionId, rows.slice(0, pageSize));
  selected.sort((a, b) => Number(a.created_at) - Number(b.created_at) || Number(a.seq) - Number(b.seq));
  const first = selected[0];
  const hasMore = first ? hasEarlierMessages(db, sessionId, first) : false;
  return {
    messages: selected.map(mapMessageRow),
    hasMore: hasMore || (rawHasMore && selected.length === 0),
    nextCursor: hasMore && first ? encodeMessageCursor({ createdAt: Number(first.created_at), seq: Number(first.seq) }) : null,
    totalCost: sessionTotalCost(db, sessionId),
  };
}
