/** 会话全文索引：FTS5 只存规范化文本，原始预览单独保留用于结果摘要。 */
import type Database from 'better-sqlite3';
import { isHiddenMessage } from '../../db-schema';

export interface SessionSearchHit {
  sessionId: string;
  messageId?: string;
  kind: 'title' | 'message';
  snippet: string;
  score: number;
}

interface SessionTitleDoc {
  id: string;
  title: string;
  tenantId: string;
  workspaceId?: string;
}

interface MessageDoc {
  id: string;
  sessionId: string;
  role: string;
  content: string | null;
}

const MAX_PREVIEW = 400;
const MAX_TERMS = 8;
/** 更换分词/规范化规则时递增；旧状态行会触发一次整轮重建。 */
export const SEARCH_INDEX_VERSION = 2;
const CJK = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const SEARCHABLE = /[\p{L}\p{N}]/u;

/** 中文逐字加空格；unicode61 才能把连续中文切成可检索的短语 token。 */
export function normalizeSearchText(input: string): string {
  let out = '';
  for (const ch of Array.from(input.normalize('NFKC'))) {
    out += CJK.test(ch) ? ` ${ch} ` : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * 用户输入转成 FTS5 查询：空白分隔的词项用 AND 组合，显式引号保留为整段短语。
 * 例如「管理 项目」不再要求原文按这个顺序出现；中文无空格查询仍按整段短语。
 */
export function buildSearchMatch(query: string): string | null {
  const text = query.normalize('NFKC').replace(/[“”]/g, '"');
  const segments: string[] = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  for (const match of text.matchAll(pattern)) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    if (raw) segments.push(raw);
    if (segments.length >= MAX_TERMS) break;
  }
  const terms = segments
    .map((segment) => normalizeSearchText(segment).replace(/["'*]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((term) => term && SEARCHABLE.test(term));
  return terms.length ? terms.map((term) => `"${term}"`).join(' AND ') : null;
}

function previewOf(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_PREVIEW);
}

function removeDoc(db: Database.Database, sessionId: string, messageId: string, kind: 'title' | 'message'): void {
  db.prepare('DELETE FROM session_search WHERE session_id = ? AND message_id = ? AND kind = ?').run(sessionId, messageId, kind);
}

function insertDoc(
  db: Database.Database,
  doc: { sessionId: string; tenantId: string; workspaceId?: string; messageId: string; kind: 'title' | 'message'; raw: string },
): void {
  const content = normalizeSearchText(doc.raw);
  if (!content) return;
  db.prepare(
    `INSERT INTO session_search (session_id, tenant_id, workspace_id, message_id, kind, preview, content)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(doc.sessionId, doc.tenantId, doc.workspaceId ?? null, doc.messageId, doc.kind, previewOf(doc.raw), content);
}

export function indexSessionTitle(db: Database.Database, doc: SessionTitleDoc): void {
  removeDoc(db, doc.id, '', 'title');
  insertDoc(db, { ...doc, sessionId: doc.id, messageId: '', kind: 'title', raw: doc.title });
}

export function indexMessage(db: Database.Database, message: MessageDoc): void {
  const session = db
    .prepare('SELECT tenant_id AS tenantId, workspace_id AS workspaceId FROM sessions WHERE id = ?')
    .get(message.sessionId) as { tenantId: string; workspaceId: string | null } | undefined;
  removeDoc(db, message.sessionId, message.id, 'message');
  if (!session || isHiddenMessage(message.role, message.content) || !message.content?.trim()) return;
  insertDoc(db, {
    sessionId: message.sessionId,
    tenantId: session.tenantId,
    workspaceId: session.workspaceId ?? undefined,
    messageId: message.id,
    kind: 'message',
    raw: message.content,
  });
}

export function removeSessionSearchDocs(db: Database.Database, sessionId: string): void {
  db.prepare('DELETE FROM session_search WHERE session_id = ?').run(sessionId);
}

export function removeSessionMessageDocs(db: Database.Database, sessionId: string): void {
  db.prepare("DELETE FROM session_search WHERE session_id = ? AND kind = 'message'").run(sessionId);
}

/** 整轮重建索引并写入版本；删除、索引与状态行在同一个事务里，失败不会留下半成品。 */
export function rebuildSessionSearchIndex(db: Database.Database): number {
  const rebuild = db.transaction(() => {
    db.prepare('DELETE FROM session_search').run();
    const sessions = db.prepare('SELECT id, title, tenant_id AS tenantId, workspace_id AS workspaceId FROM sessions').all() as Array<{
      id: string;
      title: string;
      tenantId: string;
      workspaceId: string | null;
    }>;
    for (const session of sessions) {
      indexSessionTitle(db, { ...session, workspaceId: session.workspaceId ?? undefined });
    }
    const messages = db
      .prepare("SELECT id, session_id AS sessionId, role, content FROM messages WHERE content IS NOT NULL AND content <> ''")
      .all() as MessageDoc[];
    for (const message of messages) indexMessage(db, message);
    db.prepare('INSERT OR REPLACE INTO session_search_state (id, rebuilt_at, index_version) VALUES (1, ?, ?)').run(
      Date.now(),
      SEARCH_INDEX_VERSION,
    );
    return (db.prepare('SELECT COUNT(*) AS n FROM session_search').get() as { n: number }).n;
  });
  return rebuild();
}

/** 首次启动、迁移或索引版本变化时重建；版本一致时直接复用。 */
export function ensureSessionSearchIndex(db: Database.Database): void {
  const state = db.prepare('SELECT index_version AS version FROM session_search_state WHERE id = 1').get() as
    | { version: number }
    | undefined;
  if (state?.version === SEARCH_INDEX_VERSION) return;
  rebuildSessionSearchIndex(db);
}

function excerpt(raw: string, query: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const needle = query.replace(/\s+/g, '');
  const index = needle ? clean.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (index < 0) return clean.length > 160 ? `${clean.slice(0, 160)}…` : clean;
  const start = Math.max(0, index - 40);
  const end = Math.min(clean.length, start + 160);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

/** 同名会话只保留得分最高的一个文档；归档会话在拿到 session 后过滤。 */
export function searchSessionDocs(
  db: Database.Database,
  query: string,
  tenantId: string,
  workspaceId?: string,
  limit = 20,
  includeArchived = false,
): SessionSearchHit[] {
  const match = buildSearchMatch(query);
  if (!match || Array.from(query.trim()).length < 2) return [];
  const scope = workspaceId ? 'AND s.workspace_id = ?' : '';
  const archived = includeArchived ? '' : 'AND s.archived = 0';
  const params: Array<string | number> = [match, tenantId, ...(workspaceId ? [workspaceId] : []), 200];
  const rows = db
    .prepare(
      `SELECT session_search.session_id AS sessionId, session_search.message_id AS messageId,
              session_search.kind, session_search.preview, bm25(session_search) AS score
         FROM session_search
         JOIN sessions s ON s.id = session_search.session_id
        WHERE session_search MATCH ? AND s.tenant_id = ? ${archived} ${scope}
        ORDER BY score LIMIT ?`,
    )
    .all(...params) as Array<{
    sessionId: string;
    messageId: string;
    kind: 'title' | 'message';
    preview: string;
    score: number;
  }>;
  const best = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const current = best.get(row.sessionId);
    if (!current || row.score < current.score) best.set(row.sessionId, row);
  }
  return [...best.values()].slice(0, limit).map((row) => ({
    sessionId: row.sessionId,
    messageId: row.messageId || undefined,
    kind: row.kind,
    snippet: excerpt(row.preview, query),
    score: row.score,
  }));
}
