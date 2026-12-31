/** server/store/sqlite/checkpoints.ts —— 断点续跑与工具幂等副作用仓储（ADR 0007） */
import type Database from 'better-sqlite3';
import type { ToolResult } from '../../../kernel/types';

export const CHECKPOINT_MAX_HISTORY = 200;
export const CHECKPOINT_MAX_BYTES = 512 * 1024;
export const CHECKPOINT_DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const CHECKPOINT_SCHEMA_VERSION = 1;

export interface CheckpointStep {
  phase: 'turn_end' | 'tool_pending';
  pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string };
}

export interface CheckpointView {
  schemaVersion: number;
  turn: number;
  runId?: string;
  task?: import('../../../kernel/task-verifier').TaskContract;
  toolResults?: { name: string; ok: boolean; evidence?: import('../../../kernel/types').ToolEvidence[] }[];
  costUsd?: number;
  history: { role: string; content: string | null; tool_calls?: unknown; tool_call_id?: string }[];
  createdAt: number;
  truncated?: boolean;
  originalLength?: number;
  step?: CheckpointStep;
}

function assemblePayload(
  kept: { role: string; content: string | null; tool_calls?: unknown; tool_call_id?: string }[],
  originalLength: number,
  truncated: boolean,
  task?: import('../../../kernel/task-verifier').TaskContract,
  toolResults?: { name: string; ok: boolean; evidence?: import('../../../kernel/types').ToolEvidence[] }[],
  costUsd?: number,
  step?: CheckpointStep,
) {
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    messages: kept,
    ...(truncated ? { truncated: true, originalLength } : {}),
    ...(task ? { task } : {}),
    ...(toolResults ? { toolResults } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(step ? { step } : {}),
  };
}

export class SqliteCheckpointRepo {
  constructor(
    private readonly db: Database.Database,
    private readonly getRetentionMs: () => number,
  ) {}

  saveCheckpoint(
    sessionId: string,
    turn: number,
    history: { role: string; content: string | null; tool_calls?: unknown; tool_call_id?: string }[],
    runId?: string,
    task?: import('../../../kernel/task-verifier').TaskContract,
    toolResults?: { name: string; ok: boolean; evidence?: import('../../../kernel/types').ToolEvidence[] }[],
    costUsd?: number,
    step?: CheckpointStep,
  ): void {
    let kept = history;
    let truncated = false;
    const originalLength = history.length;
    if (history.length > CHECKPOINT_MAX_HISTORY) {
      kept = history.slice(-CHECKPOINT_MAX_HISTORY);
      while (kept.length > 0 && kept[0].role === 'tool') kept = kept.slice(1);
      truncated = true;
    }
    let payload = assemblePayload(kept, originalLength, truncated, task, toolResults, costUsd, step);
    while (JSON.stringify(payload).length > CHECKPOINT_MAX_BYTES && kept.length > 1) {
      kept = kept.slice(1);
      truncated = true;
      payload = assemblePayload(kept, originalLength, true, task, toolResults, costUsd, step);
    }
    this.db
      .prepare(`INSERT INTO agent_checkpoints (session_id, turn, run_id, history, created_at) VALUES (?,?,?,?,?)
                ON CONFLICT(session_id) DO UPDATE SET turn=excluded.turn, run_id=COALESCE(excluded.run_id, agent_checkpoints.run_id), history=excluded.history, created_at=excluded.created_at`)
      .run(sessionId, turn, runId ?? null, JSON.stringify(payload), Date.now());
  }

  loadCheckpoint(sessionId: string): CheckpointView | undefined {
    const r = this.db
      .prepare('SELECT turn, run_id AS runId, history, created_at AS createdAt FROM agent_checkpoints WHERE session_id = ?')
      .get(sessionId) as { turn: number; runId?: string | null; history: string; createdAt: number } | undefined;
    if (!r) return undefined;
    if (Date.now() - r.createdAt > this.getRetentionMs()) {
      this.clearCheckpoint(sessionId);
      return undefined;
    }
    return this.parseHistoryPayload(sessionId, r);
  }

  private parseHistoryPayload(
    sessionId: string,
    r: { turn: number; runId?: string | null; history: string; createdAt: number },
  ): CheckpointView | undefined {
    try {
      const parsed = JSON.parse(r.history) as unknown;
      // 兼容两种格式：旧格式 history 列直接存消息数组；新格式存 { messages, truncated?, originalLength? }
      if (Array.isArray(parsed))
        return { schemaVersion: 0, turn: r.turn, runId: r.runId ?? undefined, history: parsed, createdAt: r.createdAt };
      const obj = parsed as {
        schemaVersion?: unknown;
        messages?: unknown;
        task?: import('../../../kernel/task-verifier').TaskContract;
        toolResults?: { name: string; ok: boolean; evidence?: import('../../../kernel/types').ToolEvidence[] }[];
        costUsd?: number;
        truncated?: boolean;
        originalLength?: number;
        step?: {
          phase: 'turn_end' | 'tool_pending';
          pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string };
        };
      };
      const schemaVersion = obj?.schemaVersion === undefined ? 1 : obj.schemaVersion;
      if (schemaVersion !== CHECKPOINT_SCHEMA_VERSION) {
        this.clearCheckpoint(sessionId);
        return undefined;
      }
      if (obj && Array.isArray(obj.messages)) {
        return {
          schemaVersion: CHECKPOINT_SCHEMA_VERSION,
          turn: r.turn,
          runId: r.runId ?? undefined,
          task: obj.task,
          toolResults: obj.toolResults,
          costUsd: obj.costUsd,
          history: obj.messages,
          truncated: obj.truncated,
          originalLength: obj.originalLength,
          ...(obj.step ? { step: obj.step } : {}),
          createdAt: r.createdAt,
        };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  clearCheckpoint(sessionId: string): void {
    const tx = this.db.transaction((id: string) => {
      this.db.prepare('DELETE FROM agent_checkpoints WHERE session_id = ?').run(id);
      this.db
        .prepare(
          'DELETE FROM agent_tool_effects WHERE run_id NOT IN (SELECT run_id FROM agent_checkpoints WHERE run_id IS NOT NULL) AND run_id NOT IN (SELECT id FROM runs_v2)',
        )
        .run();
    });
    tx(sessionId);
  }

  peekToolEffect(runId: string, effectKey: string): { state: 'new' | 'done' | 'pending'; result?: ToolResult } {
    const row = this.db.prepare('SELECT status,result FROM agent_tool_effects WHERE run_id=? AND effect_key=?').get(runId, effectKey) as
      | { status: string; result: string | null }
      | undefined;
    if (!row) return { state: 'new' };
    if (row.status === 'done' && row.result) {
      try {
        return { state: 'done', result: JSON.parse(row.result) };
      } catch {
        return { state: 'pending' };
      }
    }
    return { state: 'pending' };
  }

  releaseToolEffect(runId: string, effectKey: string): void {
    this.db.prepare("DELETE FROM agent_tool_effects WHERE run_id=? AND effect_key=? AND status='pending'").run(runId, effectKey);
  }

  claimToolEffect(runId: string, effectKey: string): { state: 'new' | 'done' | 'pending'; result?: ToolResult } {
    const now = Date.now();
    let inserted: { changes: number } = { changes: 0 };
    let row!: { status: string; result: string | null };
    const tx = this.db.transaction(() => {
      inserted = this.db
        .prepare(`INSERT OR IGNORE INTO agent_tool_effects (run_id,effect_key,status,result,created_at,updated_at)
        VALUES (?,?, 'pending', NULL, ?, ?)`)
        .run(runId, effectKey, now, now);
      row = this.db.prepare('SELECT status, result FROM agent_tool_effects WHERE run_id=? AND effect_key=?').get(runId, effectKey) as {
        status: string;
        result: string | null;
      };
    });
    tx();
    if (row.status === 'done' && row.result) {
      try {
        return { state: 'done', result: JSON.parse(row.result) as import('../../../kernel/types').ToolResult };
      } catch {
        return { state: 'pending' };
      }
    }
    return inserted.changes > 0 ? { state: 'new' } : { state: 'pending' };
  }

  completeToolEffect(runId: string, effectKey: string, result: import('../../../kernel/types').ToolResult): void {
    this.db
      .prepare(`UPDATE agent_tool_effects SET status='done', result=?, updated_at=? WHERE run_id=? AND effect_key=? AND status='pending'`)
      .run(JSON.stringify(result), Date.now(), runId, effectKey);
  }

  hasPendingToolEffects(runId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM agent_tool_effects WHERE run_id=? AND status='pending' LIMIT 1").get(runId);
  }
}
