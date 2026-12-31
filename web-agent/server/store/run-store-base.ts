/** RunRepository 的账本/模型调用/子代理预算基类（Wave 6.6 从 run-store.ts 拆出）。 */
import type Database from 'better-sqlite3';
import { HistoryArchiver } from '../run-history-archive';
import type { RunArtifact } from './run-schema';
import type { RunEvent, RunRecord } from '../../kernel/run';
import type { ModelCallRecord } from '../../kernel/model-call';
import type { ModelToolCheck } from '../model-tool-check';
import { randomUUID } from 'node:crypto';
import type { ToolResult } from '../../kernel/types';
import { saveEvidenceArtifacts } from '../run/evidence-artifacts';
import { latestRunTool, readRunTool, runToolEvidence } from '../run/tool-results';
import { defaultWriteQueue } from './write-queue';
import { applyUsageDelta, type RunUsageDelta } from '../run/usage-delta';

export abstract class RunStoreBase {
  protected readonly historyArchiver: HistoryArchiver;
  abstract get(id: string, tenantId: string): RunRecord | undefined;
  abstract update(record: RunRecord, patch: Partial<RunRecord>, type?: string, data?: Record<string, unknown>): RunEvent;
  constructor(protected readonly db: Database.Database) {
    this.historyArchiver = new HistoryArchiver(db);
  }
  protected require(id: string, tenantId: string): RunRecord {
    const record = this.get(id, tenantId);
    if (!record) throw new Error('RUN_NOT_FOUND: ' + id);
    return record;
  }

  plugins(runId: string): import('../../kernel/task-plugins').TaskPluginBinding[] {
    const row = this.db.prepare('SELECT bindings FROM run_plugins_v2 WHERE run_id=?').get(runId) as { bindings: string } | undefined;
    return row ? JSON.parse(row.bindings) : [];
  }

  putPlugins(runId: string, bindings: import('../../kernel/task-plugins').TaskPluginBinding[]): void {
    this.db.prepare('INSERT OR REPLACE INTO run_plugins_v2 VALUES(?,?)').run(runId, JSON.stringify(bindings));
  }

  workspacePlugins(tenantId: string, workspace: string): import('../../kernel/task-plugins').TaskPluginBinding[] {
    return (
      this.db
        .prepare('SELECT binding FROM workspace_plugins_v2 WHERE tenant_id=? AND workspace=? ORDER BY plugin_id')
        .all(tenantId, workspace) as { binding: string }[]
    ).map((row) => JSON.parse(row.binding));
  }

  saveWorkspacePlugin(tenantId: string, workspace: string, binding: import('../../kernel/task-plugins').TaskPluginBinding): void {
    this.db
      .prepare('INSERT OR REPLACE INTO workspace_plugins_v2 VALUES(?,?,?,?)')
      .run(tenantId, workspace, binding.id, JSON.stringify(binding));
  }

  pluginGrant(tenantId: string, workspace: string): import('../../kernel/task-plugins').PluginDevelopmentGrant {
    const row = this.db
      .prepare('SELECT grant_json FROM plugin_development_v2 WHERE tenant_id=? AND workspace=?')
      .get(tenantId, workspace) as { grant_json: string } | undefined;
    return row ? JSON.parse(row.grant_json) : { enabled: false, permissions: [], dependencies: [] };
  }

  setPluginGrant(tenantId: string, workspace: string, grant: import('../../kernel/task-plugins').PluginDevelopmentGrant): void {
    this.db.prepare('INSERT OR REPLACE INTO plugin_development_v2 VALUES(?,?,?)').run(tenantId, workspace, JSON.stringify(grant));
  }

  modelCalls(runId: string, offset = 0, limit = 100): ModelCallRecord[] {
    return (
      this.db.prepare('SELECT record FROM run_model_calls_v2 WHERE run_id=? ORDER BY rowid LIMIT ? OFFSET ?').all(runId, limit, offset) as {
        record: string;
      }[]
    ).map((row) => JSON.parse(row.record));
  }

  reportedModelUsage(tenantId: string, providerId: string, model: string, limit = 200): ModelCallRecord[] {
    const rows = this.db
      .prepare(`
      SELECT c.record FROM run_model_calls_v2 c
      JOIN runs_v2 r ON r.id = c.run_id
      WHERE r.tenant_id=?
        AND json_extract(c.record,'$.providerId')=?
        AND json_extract(c.record,'$.model')=?
        AND json_extract(c.record,'$.status')='completed'
        AND json_extract(c.record,'$.usageStatus')='reported'
      ORDER BY c.rowid DESC LIMIT ?
    `)
      .all(tenantId, providerId, model, Math.max(1, Math.min(500, limit))) as { record: string }[];
    return rows.map((row) => JSON.parse(row.record) as ModelCallRecord);
  }

  startModelCall(record: ModelCallRecord): void {
    this.db.prepare('INSERT INTO run_model_calls_v2 VALUES(?,?,?)').run(record.id, record.runId ?? '', JSON.stringify(record));
  }

  finishModelCall(record: ModelCallRecord): boolean {
    const row = this.db.prepare('SELECT record FROM run_model_calls_v2 WHERE id=? AND run_id=?').get(record.id, record.runId ?? '') as
      | { record: string }
      | undefined;
    if (!row || JSON.parse(row.record).status !== 'running') return false;
    this.db.prepare('UPDATE run_model_calls_v2 SET record=? WHERE id=?').run(JSON.stringify(record), record.id);
    return true;
  }

  modelReservations(run: RunRecord): number {
    const rows = this.db
      .prepare(`WITH RECURSIVE descendants(id) AS (
      SELECT id FROM runs_v2 WHERE id=? AND tenant_id=?
      UNION ALL SELECT r.id FROM runs_v2 r JOIN descendants d ON r.parent_id=d.id WHERE r.tenant_id=?
    ) SELECT c.record FROM run_model_calls_v2 c JOIN descendants d ON d.id=c.run_id
      WHERE json_extract(c.record,'$.status')='running' OR json_extract(c.record,'$.cost') IS NULL OR json_extract(c.record,'$.usageStatus')!='reported'`)
      .all(run.id, run.tenantId, run.tenantId) as { record: string }[];
    return rows
      .map((row) => JSON.parse(row.record) as ModelCallRecord)
      .reduce((sum, call) => sum + Math.max(0, (call.reservedCost ?? 0) - (call.cost ?? 0)), 0);
  }

  modelTokenReservations(run: RunRecord): number {
    const rows = this.db
      .prepare(`WITH RECURSIVE descendants(id) AS (
      SELECT id FROM runs_v2 WHERE id=? AND tenant_id=?
      UNION ALL SELECT r.id FROM runs_v2 r JOIN descendants d ON r.parent_id=d.id WHERE r.tenant_id=?
    ) SELECT c.record FROM run_model_calls_v2 c JOIN descendants d ON d.id=c.run_id
      WHERE json_extract(c.record,'$.status')='running' OR json_extract(c.record,'$.usageStatus')!='reported'`)
      .all(run.id, run.tenantId, run.tenantId) as { record: string }[];
    return rows
      .map((row) => JSON.parse(row.record) as ModelCallRecord)
      .reduce((sum, call) => {
        const reservedTokens = call.reservedTokens;
        const reserved = reservedTokens !== undefined && Number.isSafeInteger(reservedTokens) && reservedTokens >= 0 ? reservedTokens : 0;
        return sum + Math.max(0, reserved - ((call.input ?? 0) + (call.output ?? 0)));
      }, 0);
  }

  acknowledgeBilling(run: RunRecord): RunRecord {
    this.update(run, { billingAcknowledgedAt: Date.now(), billingNotice: undefined }, 'billing_acknowledged', {});
    return run;
  }

  artifacts(runId: string): RunArtifact[] {
    return (this.db.prepare('SELECT record FROM run_artifacts_v2 WHERE run_id=? ORDER BY rowid').all(runId) as { record: string }[]).map(
      (row) => JSON.parse(row.record),
    );
  }

  saveModelToolCheck(provider: string, model: string, check: ModelToolCheck): void {
    this.db.prepare('INSERT OR REPLACE INTO model_tool_checks_v2 VALUES(?,?,?)').run(provider, model, JSON.stringify(check));
  }

  modelToolCheck(provider: string, model: string): ModelToolCheck | undefined {
    const row = this.db.prepare('SELECT record FROM model_tool_checks_v2 WHERE provider_id=? AND model=?').get(provider, model) as
      | { record: string }
      | undefined;
    return row ? JSON.parse(row.record) : undefined;
  }

  saveModelInput(runId: string, input: Parameters<NonNullable<import('../../kernel/loop').RunOptions['onModelInput']>>[0]): void {
    this.db
      .prepare('INSERT INTO run_model_inputs_v2 VALUES(?,?,?,?,?)')
      .run(randomUUID(), runId, input.turn, Date.now(), JSON.stringify(input));
  }

  modelInputs(runId: string, limit = 10, before?: string) {
    const rows = this.db
      .prepare(
        'SELECT id,turn,created_at,input FROM run_model_inputs_v2 WHERE run_id=? AND (? IS NULL OR rowid < (SELECT rowid FROM run_model_inputs_v2 WHERE id=? AND run_id=?)) ORDER BY rowid DESC LIMIT ?',
      )
      .all(runId, before ?? null, before ?? null, runId, Math.max(1, Math.min(100, limit))) as {
      id: string;
      turn: number;
      created_at: number;
      input: string;
    }[];
    return rows.map((row) => ({ id: row.id, turn: row.turn, createdAt: row.created_at, ...JSON.parse(row.input) }));
  }

  startTool(
    runId: string,
    id: string,
    name: string,
    argsSummary: string,
    meta?: { version?: string; sideEffect?: 'none' | 'read' | 'write' | 'external' | 'irreversible' },
  ): void {
    this.db
      .prepare(
        'INSERT INTO run_tool_calls_v2(run_id,call_id,name,args_summary,status,started_at,tool_version,side_effect) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(runId, id, name, argsSummary, 'started', Date.now(), meta?.version ?? null, meta?.sideEffect ?? null);
  }

  finishTool(runId: string, id: string, result: ToolResult): void {
    const evidenceItems = (result.ok ? (result.evidence ?? []) : []).filter((evidence) => evidence.artifact && evidence.ref);
    if (evidenceItems.length) saveEvidenceArtifacts(this.db, runId, id, evidenceItems, () => this.artifacts(runId));
    const call = this.db.prepare('SELECT side_effect AS sideEffect FROM run_tool_calls_v2 WHERE run_id=? AND call_id=?').get(runId, id) as
      | { sideEffect: string | null }
      | undefined;
    const sideEffectOutcome =
      result.failure?.outcome ??
      (result.ok ? (call?.sideEffect === 'none' || call?.sideEffect === 'read' || !call?.sideEffect ? 'none' : 'applied') : 'not_started');
    this.db
      .prepare('UPDATE run_tool_calls_v2 SET status=?,finished_at=?,result=?,side_effect_outcome=? WHERE run_id=? AND call_id=?')
      .run(
        result.failure?.outcome === 'unknown' ? 'unknown' : result.ok ? 'succeeded' : 'failed',
        Date.now(),
        JSON.stringify(result),
        sideEffectOutcome,
        runId,
        id,
      );
  }

  readTool(runId: string, id: string, offset?: number, limit?: number) {
    return readRunTool(this.db, runId, id, offset, limit);
  }

  latestTool(runId: string, name: string) {
    return latestRunTool(this.db, runId, name);
  }

  toolCalls(runId: string) {
    const rows = this.db
      .prepare(
        "SELECT call_id AS id,name,args_summary AS argsSummary,status,started_at AS startedAt,finished_at AS finishedAt,tool_version AS version,side_effect AS sideEffect,side_effect_outcome AS sideEffectOutcome,json_extract(result,'$.failure') AS failure FROM run_tool_calls_v2 WHERE run_id=? ORDER BY rowid",
      )
      .all(runId) as {
      id: string;
      name: string;
      argsSummary: string;
      status: string;
      startedAt: number;
      finishedAt: number | null;
      version: string | null;
      sideEffect: 'none' | 'read' | 'write' | 'external' | 'irreversible' | null;
      sideEffectOutcome: 'none' | 'not_started' | 'applied' | 'unknown' | null;
      failure: string | null;
    }[];
    return rows.map(({ failure, version, sideEffect, sideEffectOutcome, ...row }) => ({
      ...row,
      ...(version ? { version } : {}),
      ...(sideEffect ? { sideEffect } : {}),
      ...(sideEffectOutcome ? { sideEffectOutcome } : {}),
      ...(failure ? { failure: JSON.parse(failure) as NonNullable<ToolResult['failure']> } : {}),
    }));
  }

  toolEvidence(runId: string) {
    return runToolEvidence(this.db, runId);
  }

  transaction<T>(work: () => T): T {
    return defaultWriteQueue.run(() => this.db.transaction(work)()); // ADR 0007：单写者
  }

  children(parentId: string, tenantId: string): RunRecord[] {
    const rows = this.db.prepare('SELECT record FROM runs_v2 WHERE parent_id=? AND tenant_id=? ORDER BY rowid').all(parentId, tenantId) as {
      record: string;
    }[];
    return rows.map((row) => JSON.parse(row.record));
  }

  availableBudget(record: RunRecord): number | undefined {
    if (record.budgetUsd === undefined) return;
    const current = this.require(record.id, record.tenantId);
    const budget = current.budgetUsd;
    if (budget === undefined) return undefined;
    const { reserved } = this.db
      .prepare('SELECT COALESCE(SUM(amount),0) AS reserved FROM run_budget_reservations_v2 WHERE parent_id=?')
      .get(record.id) as { reserved: number };
    return Math.max(0, budget - current.cost - reserved);
  }

  availableTokenBudget(record: RunRecord): number | undefined {
    if (record.budgetTokens === undefined) return undefined;
    const current = this.require(record.id, record.tenantId);
    const budget = current.budgetTokens;
    if (budget === undefined) return undefined;
    const { reserved } = this.db
      .prepare('SELECT COALESCE(SUM(amount),0) AS reserved FROM run_token_reservations_v2 WHERE parent_id=?')
      .get(record.id) as { reserved: number };
    return Math.max(0, budget - current.tokensIn - current.tokensOut - reserved);
  }

  reserveChild(parent: RunRecord, childId: string, requested?: number): number | undefined {
    return this.transaction(() => {
      const available = this.availableBudget(parent);
      const amount = requested;
      if (
        amount !== undefined &&
        (!Number.isFinite(amount) ||
          amount < 0 ||
          (available !== undefined && parent.budgetPolicy === 'enforce' && amount > available + 1e-10))
      )
        throw new Error('任务剩余预算不足');
      this.db.prepare('INSERT INTO run_budget_reservations_v2 VALUES(?,?,?)').run(childId, parent.id, amount ?? 0);
      return amount;
    });
  }

  reserveChildTokens(parent: RunRecord, childId: string, requested?: number): number | undefined {
    return this.transaction(() => {
      const available = this.availableTokenBudget(parent);
      if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 0))
        throw new Error('任务 token 预算必须是非负安全整数');
      const amount = requested;
      if (amount !== undefined && available !== undefined && amount > available) throw new Error('任务剩余 token 预算不足');
      this.db.prepare('INSERT INTO run_token_reservations_v2 VALUES(?,?,?)').run(childId, parent.id, amount ?? 0);
      return amount;
    });
  }

  releaseChild(childId: string): void {
    this.db.prepare('DELETE FROM run_budget_reservations_v2 WHERE run_id=?').run(childId);
    this.db.prepare('DELETE FROM run_token_reservations_v2 WHERE run_id=?').run(childId);
  }

  accountAncestors(child: RunRecord, delta: RunUsageDelta): RunEvent[] {
    const events: RunEvent[] = [];
    const tokenDelta = delta.tokensIn + delta.tokensOut;
    let current = child;
    while (current.parentId) {
      this.db.prepare('UPDATE run_budget_reservations_v2 SET amount=MAX(0,amount-?) WHERE run_id=?').run(delta.cost, current.id);
      this.db.prepare('UPDATE run_token_reservations_v2 SET amount=MAX(0,amount-?) WHERE run_id=?').run(tokenDelta, current.id);
      const parent = this.get(current.parentId, child.tenantId);
      if (!parent) throw new Error('Parent task missing');
      events.push(
        this.update(
          parent,
          {
            ...applyUsageDelta(parent, delta),
          },
          'usage',
          { sourceRunId: child.id, ...delta },
        ),
      );
      current = parent;
    }
    return events;
  }
}
