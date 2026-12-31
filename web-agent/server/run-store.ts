import { listSessionViews, readRunHistory } from './run/tool-results';
import { type HistorySearchRow, toHistorySearchHit } from './run/history-search';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { RunCheckpoint, RunEvent, RunRecord, RunStatus } from '../kernel/run';
import type { LLMMessage } from '../kernel/types';
import * as rq from './store/run-queries';
import type { RunListOptions } from './store/run-queries';
import { RunStoreBase } from './store/run-store-base';
export { RUN_SCHEMA, type RunArtifact } from './store/run-schema';

/** State and its public event commit together; subscribers only observe committed facts. */
export class RunRepository extends RunStoreBase {
  constructor(db: Database.Database) {
    super(db);
  }
  /** 预算计算只在已存在的 run 上发生；记录缺失说明调用方传错了 id */

  active(tenantId: string, sessionId?: string): RunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT record FROM runs_v2 WHERE tenant_id=? AND status IN ('queued','running','waiting_approval','stopping') ${sessionId ? 'AND session_id=?' : ''}`,
      )
      .all(...(sessionId ? [tenantId, sessionId] : [tenantId])) as { record: string }[];
    return rows.map((row) => JSON.parse(row.record));
  }
  get(id: string, tenantId: string): RunRecord | undefined {
    const row = this.db.prepare('SELECT record FROM runs_v2 WHERE id=? AND tenant_id=?').get(id, tenantId) as
      | { record: string }
      | undefined;
    return row ? JSON.parse(row.record) : undefined;
  }
  list = (tenantId: string, sessionId?: string, options?: RunListOptions) => rq.listRunRecords(this.db, tenantId, sessionId, options);
  status = (id: string, tenantId: string): RunStatus | undefined => rq.selectRunStatus(this.db, id, tenantId);
  activeRootSummaries = (tenantId: string, sessionId?: string) => rq.selectActiveRootSummaries(this.db, tenantId, sessionId);
  appendStreamEvent = (record: RunRecord, type: string, data: Record<string, unknown>) => rq.appendStreamEvent(this, record, type, data);
  byRequest(tenantId: string, sessionId: string, requestKey: string): RunRecord | undefined {
    const row = this.db
      .prepare('SELECT record FROM runs_v2 WHERE tenant_id=? AND session_id=? AND request_key=?')
      .get(tenantId, sessionId, requestKey) as { record: string } | undefined;
    return row ? JSON.parse(row.record) : undefined;
  }
  create(record: RunRecord, requestKey?: string): RunEvent {
    return this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO runs_v2(id,session_id,tenant_id,parent_id,status,record,request_key) VALUES(?,?,?,?,?,?,?)')
        .run(
          record.id,
          record.sessionId,
          record.tenantId,
          record.parentId ?? null,
          record.status,
          JSON.stringify(record),
          requestKey ?? null,
        );
      return this.append(record.id, 'state', { status: record.status });
    })();
  }
  update(record: RunRecord, patch: Partial<RunRecord>, type = 'state', data?: Record<string, unknown>): RunEvent {
    return this.db.transaction(() => {
      const stored = this.get(record.id, record.tenantId);
      if (stored && stored !== record) Object.assign(record, stored);
      Object.assign(record, patch, { updatedAt: Date.now() });
      this.db.prepare('UPDATE runs_v2 SET status=?,record=? WHERE id=?').run(record.status, JSON.stringify(record), record.id);
      return this.append(record.id, type, data ?? { status: record.status });
    })();
  }
  append(runId: string, type: string, data: Record<string, unknown>): RunEvent {
    return this.db.transaction(() => {
      const { seq } = this.db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM run_events_v2 WHERE run_id=?').get(runId) as {
        seq: number;
      };
      const event = { runId, seq, type, data, createdAt: Date.now() };
      this.db.prepare('INSERT INTO run_events_v2 VALUES(?,?,?,?,?)').run(runId, seq, type, JSON.stringify(data), event.createdAt);
      return event;
    })();
  }
  events(runId: string, after = 0, limit = 500): RunEvent[] {
    const rows = this.db.prepare('SELECT * FROM run_events_v2 WHERE run_id=? AND seq>? ORDER BY seq LIMIT ?').all(runId, after, limit) as {
      run_id: string;
      seq: number;
      type: string;
      data: string;
      created_at: number;
    }[];
    return rows.map((row) => ({ runId: row.run_id, seq: row.seq, type: row.type, data: JSON.parse(row.data), createdAt: row.created_at }));
  }
  eventCursor(runId: string): number {
    return (this.db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM run_events_v2 WHERE run_id=?').get(runId) as { seq: number }).seq;
  }
  sessionViews(sessionId: string, tenantId: string): { runId: string; createdAt: number; view: unknown }[] {
    return listSessionViews(this.db, tenantId, sessionId);
  }
  checkpoint(runId: string): RunCheckpoint | undefined {
    const row = this.db.prepare('SELECT data FROM run_checkpoints_v2 WHERE run_id=?').get(runId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  saveCheckpoint(runId: string, data: RunCheckpoint): void {
    this.transaction(() => {
      this.archiveHistory(runId, data.history);
      this.db
        .prepare('INSERT INTO run_checkpoints_v2 VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET data=excluded.data')
        .run(runId, JSON.stringify(data));
    });
  }
  archiveHistory(runId: string, messages: LLMMessage[]): void {
    this.historyArchiver.archive(runId, messages);
  }
  searchHistory(runId: string, query: string, offset = 0, limit = 10) {
    const rows = this.db
      .prepare(
        'SELECT message_id,message FROM run_history_v2 WHERE run_id=? AND INSTR(LOWER(message),LOWER(?))>0 ORDER BY rowid LIMIT ? OFFSET ?',
      )
      .all(runId, query, Math.min(20, Math.max(1, limit)), Math.max(0, offset)) as HistorySearchRow[];
    return rows.map(toHistorySearchHit);
  }
  readHistory(runId: string, messageId: string, offset = 0, limit = 8000) {
    return readRunHistory(this.db, runId, messageId, offset, limit);
  }
  messageByRequest(runId: string, requestKey: string): { id: string; content: string } | undefined {
    return this.db.prepare('SELECT id,content FROM run_messages_v2 WHERE run_id=? AND request_key=?').get(runId, requestKey) as
      | { id: string; content: string }
      | undefined;
  }
  supplementStatus(runId: string): { queued: number; delivered: number } {
    return this.db
      .prepare(
        'SELECT COUNT(*) - COALESCE(SUM(delivered), 0) AS queued, COALESCE(SUM(delivered), 0) AS delivered FROM run_messages_v2 WHERE run_id=?',
      )
      .get(runId) as { queued: number; delivered: number };
  }
  addMessage(runId: string, content: string, requestKey?: string): string {
    const id = randomUUID();
    if (requestKey) {
      const existing = this.db.prepare('SELECT id FROM run_messages_v2 WHERE run_id=? AND request_key=?').get(runId, requestKey) as
        | { id: string }
        | undefined;
      if (existing) return existing.id;
    }
    this.db
      .prepare('INSERT INTO run_messages_v2(id,run_id,content,created_at,request_key) VALUES(?,?,?,?,?)')
      .run(id, runId, content, Date.now(), requestKey ?? null);
    return id;
  }
  deliverMessages(runId: string, checkpoint: RunCheckpoint): { id: string; content: string }[] {
    return this.db.transaction(() => {
      const rows = this.db.prepare('SELECT id,content FROM run_messages_v2 WHERE run_id=? AND delivered=0 ORDER BY rowid').all(runId) as {
        id: string;
        content: string;
      }[];
      if (rows.length) {
        checkpoint.history.push(
          ...rows.map((row) => ({
            role: 'user' as const,
            content: row.content,
            context: {
              id: row.id,
              source: 'user-supplement',
              scope: 'run' as const,
              trust: 'user' as const,
              retention: 'required' as const,
            },
          })),
        );
        this.saveCheckpoint(runId, checkpoint);
        this.db.prepare('UPDATE run_messages_v2 SET delivered=1 WHERE run_id=? AND delivered=0').run(runId);
      }
      return rows;
    })();
  }
  interruptActive(): void {
    this.db.transaction(() => {
      const rows = this.db
        .prepare("SELECT record FROM runs_v2 WHERE status IN ('queued','running','waiting_approval','stopping')")
        .all() as { record: string }[];
      for (const row of rows)
        this.update(JSON.parse(row.record), { status: 'interrupted' }, 'state', { status: 'interrupted', reason: 'process_restart' });
      this.db.prepare('DELETE FROM run_budget_reservations_v2').run();
      this.db.prepare('DELETE FROM run_token_reservations_v2').run();
      const calls = this.db.prepare("SELECT record FROM run_model_calls_v2 WHERE json_extract(record,'$.status')='running'").all() as {
        record: string;
      }[];
      for (const row of calls)
        this.finishModelCall({ ...JSON.parse(row.record), status: 'unknown', finishedAt: Date.now(), usageStatus: 'unknown' });
    })();
  }
  permission(tenantId: string, workspace: string): { profile: 'standard' | 'developer'; revision: number } {
    return (
      (this.db
        .prepare('SELECT profile,revision FROM workspace_permissions_v2 WHERE tenant_id=? AND workspace=?')
        .get(tenantId, workspace) as { profile: 'standard' | 'developer'; revision: number } | undefined) ?? {
        profile: 'standard',
        revision: 0,
      }
    );
  }
  setPermission(tenantId: string, workspace: string, profile: 'standard' | 'developer'): void {
    this.db
      .prepare(
        'INSERT INTO workspace_permissions_v2 VALUES(?,?,?,1) ON CONFLICT(tenant_id,workspace) DO UPDATE SET profile=excluded.profile,revision=revision+1',
      )
      .run(tenantId, workspace, profile);
  }
}

export const ACTIVE_RUN_STATES: ReadonlySet<RunStatus> = new Set(['queued', 'running', 'waiting_approval', 'stopping']);
