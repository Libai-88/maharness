/**
 * server/session-cursor.ts —— 会话列表的稳定游标。
 *
 * 游标只承载排序键（pinned / updatedAt / id），不承载租户或工作区；
 * 服务端始终用当前请求的 tenant/workspace 重新约束查询。游标对客户端不透明。
 */

export interface SessionCursor {
  v: 1;
  p: 0 | 1;
  u: number;
  id: string;
}

const MAX_CURSOR_LENGTH = 512;
const MAX_ID_LENGTH = 128;

export function encodeSessionCursor(row: { pinned: number; updatedAt: number; id: string }): string {
  return Buffer.from(JSON.stringify({ v: 1, p: row.pinned ? 1 : 0, u: row.updatedAt, id: row.id } satisfies SessionCursor)).toString(
    'base64url',
  );
}

export function decodeSessionCursor(raw: string): SessionCursor | null {
  if (!raw || raw.length > MAX_CURSOR_LENGTH) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<SessionCursor>;
    if (value.v !== 1) return null;
    if (value.p !== 0 && value.p !== 1) return null;
    if (typeof value.u !== 'number' || !Number.isSafeInteger(value.u) || value.u < 0) return null;
    if (typeof value.id !== 'string' || !value.id || value.id.length > MAX_ID_LENGTH) return null;
    return { v: 1, p: value.p, u: value.u, id: value.id };
  } catch {
    return null;
  }
}
