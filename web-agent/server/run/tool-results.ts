import type Database from 'better-sqlite3';
import { resultPage } from '../../kernel/tool-journal';

export function readRunTool(db: Database.Database, runId: string, id: string, offset?: number, limit?: number) {
  const row = db.prepare('SELECT result FROM run_tool_calls_v2 WHERE run_id=? AND call_id=?').get(runId, id) as
    | { result: string | null }
    | undefined;
  return row?.result ? resultPage(id, row.result, offset, limit) : undefined;
}

export function latestRunTool(db: Database.Database, runId: string, name: string) {
  const row = db
    .prepare(
      "SELECT call_id AS id, result FROM run_tool_calls_v2 WHERE run_id=? AND name=? AND status='succeeded' ORDER BY rowid DESC LIMIT 1",
    )
    .get(runId, name) as { id: string; result: string | null } | undefined;
  return row?.result ? resultPage(row.id, row.result) : undefined;
}

export function readRunHistory(db: Database.Database, runId: string, messageId: string, offset: number, limit: number) {
  const row = db.prepare('SELECT message FROM run_history_v2 WHERE run_id=? AND message_id=?').get(runId, messageId) as
    | { message: string }
    | undefined;
  return row ? resultPage(messageId, row.message, offset, limit) : undefined;
}
