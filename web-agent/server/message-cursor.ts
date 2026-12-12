/**
 * server/message-cursor.ts —— 长会话消息分页游标。
 *
 * 游标承载 messages 的 (created_at, rowid) 排序键；rowid 只用于同毫秒稳定排序，
 * 对客户端不透明。维护命令要求服务停止，避免 VACUUM 改变 rowid 后继续使用旧游标。
 */
export interface MessageCursor {
  v: 1;
  t: number;
  r: number;
}

const MAX_CURSOR_LENGTH = 256;

export function encodeMessageCursor(row: { createdAt: number; seq: number }): string {
  return Buffer.from(JSON.stringify({ v: 1, t: row.createdAt, r: row.seq } satisfies MessageCursor)).toString('base64url');
}

export function decodeMessageCursor(raw: string): MessageCursor | null {
  if (!raw || raw.length > MAX_CURSOR_LENGTH) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<MessageCursor>;
    if (value.v !== 1) return null;
    if (typeof value.t !== 'number' || !Number.isSafeInteger(value.t) || value.t < 0) return null;
    if (typeof value.r !== 'number' || !Number.isSafeInteger(value.r) || value.r < 0) return null;
    return { v: 1, t: value.t, r: value.r };
  } catch {
    return null;
  }
}
