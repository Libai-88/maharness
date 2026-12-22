import type Database from 'better-sqlite3';
import { resultPage } from '../../kernel/tool-journal';
import type { ToolEvidence } from '../../kernel/types';

export function readRunTool(db: Database.Database, runId: string, id: string, offset?: number, limit?: number) {
  const row = db.prepare('SELECT result FROM run_tool_calls_v2 WHERE run_id=? AND call_id=?').get(runId, id) as
    | { result: string | null }
    | undefined;
  return row?.result ? resultPage(id, row.result, offset, limit) : undefined;
}

export function runToolEvidence(db: Database.Database, runId: string) {
  const rows = db
    .prepare(
      "SELECT call_id AS callId, name, json_extract(result,'$.evidence') AS evidence FROM run_tool_calls_v2 WHERE run_id=? AND status='succeeded' AND json_type(result,'$.evidence')='array' ORDER BY rowid LIMIT 200",
    )
    .all(runId) as { callId: string; name: string; evidence: string }[];
  return rows.map((row) => ({ callId: row.callId, name: row.name, evidence: JSON.parse(row.evidence) as ToolEvidence[] }));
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

export function listSessionViews(db: Database.Database, tenantId: string, sessionId: string) {
  const rows = db
    .prepare(`
      SELECT r.id AS runId, e.created_at AS createdAt, json_extract(e.data, '$.view') AS view
      FROM runs_v2 r JOIN run_events_v2 e ON e.run_id = r.id
      WHERE r.tenant_id = ? AND r.session_id = ? AND r.parent_id IS NULL
        AND e.type = 'tool_result' AND json_type(e.data, '$.view') = 'object'
        AND e.seq = (
          SELECT MAX(seq) FROM run_events_v2
          WHERE run_id = r.id AND type = 'tool_result' AND json_type(data, '$.view') = 'object'
        )
      ORDER BY e.seq
    `)
    .all(tenantId, sessionId) as { runId: string; createdAt: number; view: string }[];
  return rows.map((row) => ({ ...row, view: JSON.parse(row.view) }));
}
