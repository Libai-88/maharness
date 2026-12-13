/**
 * server/store/sqlite/schema-maintenance.ts —— 运行明细表的单一定义与批量清删。
 *
 * 会话删除和维护清理都必须走同一份表清单，避免新增 run 明细表时漏删。
 */
import type Database from 'better-sqlite3';

/** 这些表的行只服务于运行过程回放/恢复，保留窗口外可以清理。 */
export const RUN_DETAIL_TABLES = [
  'run_events_v2',
  'run_model_inputs_v2',
  'run_model_calls_v2',
  'run_tool_calls_v2',
  'run_messages_v2',
  'run_history_v2',
  'run_materials_v1',
  'run_artifacts_v2',
  'run_checkpoints_v2',
  'run_plugins_v2',
  'run_budget_reservations_v2',
  'run_token_reservations_v2',
  'agent_tool_effects',
] as const;

const RESERVATION_TABLES = new Set(['run_budget_reservations_v2', 'run_token_reservations_v2']);
const DELETE_CHUNK = 400;

export function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

/** 删除一组 run 的全部重明细；runs_v2 审计行不在这里删。 */
export function deleteRunDetailRows(db: Database.Database, runIds: string[]): { runs: number; rows: Record<string, number> } {
  const result = { runs: runIds.length, rows: {} as Record<string, number> };
  if (runIds.length === 0) return result;

  for (const table of RUN_DETAIL_TABLES) {
    if (!tableExists(db, table)) continue;
    const reservation = RESERVATION_TABLES.has(table);
    let deleted = 0;
    for (let index = 0; index < runIds.length; index += DELETE_CHUNK) {
      const part = runIds.slice(index, index + DELETE_CHUNK);
      const statement = reservation
        ? `DELETE FROM "${table}" WHERE run_id IN (${placeholders(part.length)}) OR parent_id IN (${placeholders(part.length)})`
        : `DELETE FROM "${table}" WHERE run_id IN (${placeholders(part.length)})`;
      const params = reservation ? [...part, ...part] : part;
      deleted += db.prepare(statement).run(...params).changes;
    }
    result.rows[table] = deleted;
  }
  return result;
}
