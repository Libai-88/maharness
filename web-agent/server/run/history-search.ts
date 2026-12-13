import type { LLMMessage } from '../../kernel/types';

export interface HistorySearchRow {
  message_id: string;
  message: string;
}

/** 搜索结果行只解析一次 message，content 与 truncated 复用同一份解析结果。 */
export function toHistorySearchHit(
  row: HistorySearchRow,
): Omit<LLMMessage, 'content'> & { id: string; content: string; truncated: boolean } {
  const message = JSON.parse(row.message) as LLMMessage;
  const content = String(message.content ?? '');
  return { ...message, id: row.message_id, content: content.slice(0, 4000), truncated: content.length > 4000 };
}
