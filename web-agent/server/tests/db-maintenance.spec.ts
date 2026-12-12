import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { RunRecord, RunStatus } from '../../kernel/run';
import { Store } from '../db';
import { applyRunMaintenance, backupDatabase, databaseStats, planRunMaintenance, verifyDatabaseFile } from '../db-maintenance';

const roots: string[] = [];
const DAY = 86_400_000;

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function tempPath(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return join(root, 'test.db');
}

function runRecord(id: string, sessionId: string, status: RunStatus, updatedAt: number): RunRecord {
  return {
    id,
    sessionId,
    tenantId: 'default',
    rootId: id,
    depth: 0,
    objective: id,
    providerId: 'provider',
    model: 'model',
    status,
    authorization: { workspace: 'C:\\tmp', profile: 'standard', readOnly: false, revision: 0 },
    createdAt: updatedAt,
    updatedAt,
    cost: 0,
    tokensIn: 0,
    tokensOut: 0,
  };
}

function insertRun(db: Database.Database, record: RunRecord): void {
  db.prepare('INSERT INTO runs_v2(id,session_id,tenant_id,parent_id,status,record,request_key) VALUES(?,?,?,?,?,?,?)').run(
    record.id,
    record.sessionId,
    record.tenantId,
    record.parentId ?? null,
    record.status,
    JSON.stringify(record),
    null,
  );
}

function insertDetails(db: Database.Database, runId: string): void {
  const statements: Array<[string, unknown[]]> = [
    ['INSERT OR IGNORE INTO run_events_v2(run_id,seq,type,data,created_at) VALUES(?,?,?,?,?)', [runId, 1, 'state', '{}', 1]],
    ['INSERT INTO run_model_inputs_v2(id,run_id,turn,created_at,input) VALUES(?,?,?,?,?)', [`${runId}-input`, runId, 1, 1, '{}']],
    ['INSERT INTO run_model_calls_v2(id,run_id,record) VALUES(?,?,?)', [`${runId}-call`, runId, '{}']],
    [
      'INSERT INTO run_tool_calls_v2(run_id,call_id,name,args_summary,status,started_at) VALUES(?,?,?,?,?,?)',
      [runId, 'call-1', 'read_file', '{}', 'succeeded', 1],
    ],
    ['INSERT INTO run_messages_v2(id,run_id,content,delivered,created_at) VALUES(?,?,?,?,?)', [`${runId}-message`, runId, '{}', 1, 1]],
    ['INSERT INTO run_history_v2(run_id,message_id,message) VALUES(?,?,?)', [runId, 'message-1', '{}']],
    ['INSERT INTO run_materials_v1(run_id,material_id,version) VALUES(?,?,?)', [runId, 'material-1', 'v1']],
    ['INSERT INTO run_artifacts_v2(id,run_id,ref,record) VALUES(?,?,?,?)', [`${runId}-artifact`, runId, 'ref-1', '{}']],
    ['INSERT INTO run_checkpoints_v2(run_id,data) VALUES(?,?)', [runId, '{}']],
    ['INSERT INTO run_plugins_v2(run_id,bindings) VALUES(?,?)', [runId, '[]']],
    ['INSERT INTO run_budget_reservations_v2(run_id,parent_id,amount) VALUES(?,?,?)', [runId, runId, 1]],
    ['INSERT INTO run_token_reservations_v2(run_id,parent_id,amount) VALUES(?,?,?)', [runId, runId, 1]],
    [
      'INSERT INTO agent_tool_effects(run_id,effect_key,status,result,created_at,updated_at) VALUES(?,?,?,?,?,?)',
      [runId, 'effect-1', 'done', '{}', 1, 1],
    ],
  ];
  for (const [sql, params] of statements) db.prepare(sql).run(...params);
}

describe('数据库维护与运行记录保留', () => {
  test('只规划超过保留窗口且不在最近 N 次内的 completed run，并跳过活跃引用', () => {
    const dbPath = tempPath('mh-maintain-plan-');
    const store = new Store(dbPath);
    const sessions = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(() => store.createSession('m', '', 'default', undefined, undefined));
    store.close();

    const db = new Database(dbPath);
    const now = Date.now();
    const old = (days: number) => now - days * DAY;
    const runs: RunRecord[] = [];
    const add = (sessionId: string, count: number, baseDays: number) => {
      for (let index = 0; index < count; index++) {
        const record = runRecord(`${sessionId}-${index}`, sessionId, 'completed', old(baseDays + index));
        runs.push(record);
        insertRun(db, record);
        insertDetails(db, record.id);
      }
    };
    add(sessions[0]!.id, 3, 38);
    add(sessions[1]!.id, 1, 38);
    add(sessions[2]!.id, 3, 38);
    add(sessions[3]!.id, 3, 38);
    add(sessions[4]!.id, 3, 38);
    insertRun(db, runRecord('failed-old', sessions[5]!.id, 'failed', old(90)));
    add(sessions[6]!.id, 1, 1);
    // C 的最老 run 被 pending recovery 引用。
    db.prepare(
      `INSERT INTO scheduled_recovery_jobs_v3(id,session_id,run_id,principal_role,tenant_id,due_at,state,attempts,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run('job-1', sessions[2]!.id, runs[6]!.id, 'admin', 'default', now, 'pending', 0, now, now);
    // D 的最老 run 被当前 checkpoint 引用。
    db.prepare('INSERT INTO agent_checkpoints(session_id,turn,run_id,history,created_at) VALUES(?,?,?,?,?)').run(
      sessions[3]!.id,
      1,
      runs[9]!.id,
      '[]',
      now,
    );
    // E 的最老 run 仍有活跃子运行。
    const activeChild = runRecord('active-child', sessions[4]!.id, 'running', now);
    activeChild.parentId = runs[12]!.id;
    insertRun(db, activeChild);

    const plan = planRunMaintenance(db, { retentionDays: 30, keepRuns: 2, now });
    assert.deepEqual(
      plan.candidates.map((run) => run.id),
      [`${sessions[0]!.id}-2`],
    );
    assert.ok(plan.exclusions.recentPerSession >= 8);
    assert.equal(plan.exclusions.activeRecovery, 1);
    assert.equal(plan.exclusions.checkpoint, 1);
    assert.equal(plan.exclusions.activeParent, 1);

    const result = applyRunMaintenance(db, plan);
    assert.equal(result.runs, 1);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM run_events_v2 WHERE run_id=?').get(`${sessions[0]!.id}-2`) as { n: number }).n, 0);
    assert.ok((db.prepare('SELECT COUNT(*) AS n FROM run_events_v2 WHERE run_id=?').get(`${sessions[0]!.id}-1`) as { n: number }).n > 0);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM runs_v2').get() as { n: number }).n, runs.length + 2);
    const record = JSON.parse(
      (db.prepare('SELECT record FROM runs_v2 WHERE id=?').get(`${sessions[0]!.id}-2`) as { record: string }).record,
    ) as { prunedAt?: number };
    assert.ok(record.prunedAt);

    const second = planRunMaintenance(db, { retentionDays: 30, keepRuns: 2, now });
    assert.equal(second.candidates.length, 0);
    assert.equal(second.exclusions.alreadyPruned, 1);
    db.close();
  });

  test('备份校验与体积快照可用', async () => {
    const dbPath = tempPath('mh-maintain-backup-');
    const store = new Store(dbPath);
    store.close();
    const db = new Database(dbPath);
    const backupPath = `${dbPath}.backup`;
    await backupDatabase(db, backupPath);
    assert.deepEqual(verifyDatabaseFile(backupPath, Database), []);
    const stats = databaseStats(db, dbPath);
    assert.ok(stats.pageSize > 0);
    assert.ok(stats.pageCount > 0);
    db.close();
  });

  test('CLI 的 --report/--quiet 写出可审计 JSON 报告', () => {
    const dbPath = tempPath('mh-maintain-report-db-');
    new Store(dbPath).close();
    const reportRoot = mkdtempSync(join(tmpdir(), 'mh-maintain-report-'));
    roots.push(reportRoot);
    const reportPath = join(reportRoot, 'nested', 'maintain.json');
    const cwd = resolve(import.meta.dirname, '../..');
    const stdout = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/db-maintain.ts', '--db', dbPath, '--report', reportPath, '--quiet'],
      { cwd, encoding: 'utf8' },
    );
    assert.equal(stdout, '', '--quiet 不应向 stdout 刷报告');
    assert.ok(existsSync(reportPath), '报告文件应存在');
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      ok: boolean;
      mode: string;
      db: string;
      generatedAt: string;
      durationMs: number;
      plan: { completedRuns: number };
    };
    assert.equal(report.ok, true);
    assert.equal(report.mode, 'dry-run');
    assert.equal(report.db, dbPath);
    assert.ok(report.generatedAt);
    assert.ok(report.durationMs >= 0);
    assert.equal(report.plan.completedRuns, 0);
  });

  test('删除会话会清掉 run_model_calls/run_artifacts 等运行明细', () => {
    const dbPath = tempPath('mh-maintain-delete-');
    let store = new Store(dbPath);
    const session = store.createSession('m');
    const record = runRecord('run-delete', session.id, 'completed', Date.now());
    store.runs.create(record);
    store.close();

    const seed = new Database(dbPath);
    insertDetails(seed, record.id);
    seed.close();

    store = new Store(dbPath);
    assert.equal(store.deleteSessions([session.id]), 1);
    store.close();

    const check = new Database(dbPath, { readonly: true });
    for (const table of [
      'run_model_calls_v2',
      'run_artifacts_v2',
      'run_events_v2',
      'run_tool_calls_v2',
      'run_plugins_v2',
      'run_token_reservations_v2',
    ]) {
      assert.equal((check.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, `${table} 应无孤儿行`);
    }
    assert.equal((check.prepare('SELECT COUNT(*) AS n FROM runs_v2').get() as { n: number }).n, 0);
    check.close();
  });
});
