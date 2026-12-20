import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { RunRecord, RunStatus } from '../../kernel/run';
import { Store } from '../db';
import {
  applyRunMaintenance,
  auditOrphans,
  backupDatabase,
  databaseStats,
  planRunMaintenance,
  verifyDatabaseFile,
} from '../db-maintenance';
import { autoMaintain } from '../store/sqlite/backup';
import { deleteRunDetailRows, RUN_DETAIL_TABLES } from '../store/sqlite/schema-maintenance';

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

  test('备份轮转清理被淘汰备份的伴生文件与历史孤立文件', () => {
    const dbPath = tempPath('mh-maintain-rotate-companions-');
    new Store(dbPath).close();
    const backupDir = join(dirname(dbPath), 'backups');
    mkdirSync(backupDir, { recursive: true });

    const kept = 'agent-2000-01-03T00-00-00.db';
    const removed = ['agent-2000-01-01T00-00-00.db', 'agent-2000-01-02T00-00-00.db'];
    const orphan = 'agent-2000-01-04T00-00-00.db';
    for (const name of [...removed, kept]) {
      writeFileSync(join(backupDir, name), Buffer.alloc(16));
      for (const suffix of ['-wal', '-shm']) writeFileSync(join(backupDir, name + suffix), Buffer.alloc(16));
    }
    for (const suffix of ['-wal', '-shm']) writeFileSync(join(backupDir, orphan + suffix), Buffer.alloc(16));

    autoMaintain(dbPath, 2);

    for (const name of removed) {
      for (const suffix of ['', '-wal', '-shm']) {
        assert.equal(existsSync(join(backupDir, name + suffix)), false, `${name}${suffix} 应随轮转删除`);
      }
    }
    for (const suffix of ['-wal', '-shm']) {
      assert.equal(existsSync(join(backupDir, orphan + suffix)), false, `历史孤立文件 ${orphan}${suffix} 应被清理`);
    }
    for (const suffix of ['', '-wal', '-shm']) {
      assert.equal(existsSync(join(backupDir, kept + suffix)), true, `${kept}${suffix} 应保留`);
    }
    const current = readdirSync(backupDir).filter((file) => /^agent-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.db$/.test(file) && file !== kept);
    assert.equal(current.length, 1, '本次启动备份应保留');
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
      orphans: { actionable: { approvalRequests: number; recoveryJobs: number }; informational: Record<string, number> };
    };
    assert.equal(report.ok, true);
    assert.equal(report.mode, 'dry-run');
    assert.equal(report.db, dbPath);
    assert.ok(report.generatedAt);
    assert.ok(report.durationMs >= 0);
    assert.equal(report.plan.completedRuns, 0);
    assert.deepEqual(report.orphans.actionable, { approvalRequests: 0, recoveryJobs: 0 });
    assert.deepEqual(report.orphans.informational, { automationRunRefs: 0, organizationContractRunRefs: 0 });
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
    seed
      .prepare(
        'INSERT INTO approval_requests(id,session_id,tenant_id,name,summary,args,created_at,expires_at,decided_at,decision,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run('approval-delete', session.id, 'default', 'write_file', null, '{}', 1, 2, null, null, null);
    seed
      .prepare(
        'INSERT INTO scheduled_recovery_jobs_v3(id,session_id,run_id,principal_role,tenant_id,due_at,state,attempts,created_at,updated_at,last_error) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run('recovery-delete', session.id, record.id, 'admin', 'default', 1, 'pending', 0, 1, 1, null);
    seed
      .prepare(
        'INSERT INTO automation_occurrences_v3(id,automation_id,tenant_id,occurrence_key,due_at,state,reason,run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      )
      .run('occurrence-delete', 'automation-delete', 'default', 'key-delete', 1, 'completed', null, record.id, 1, 1);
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
    assert.equal((check.prepare('SELECT COUNT(*) AS n FROM approval_requests WHERE session_id=?').get(session.id) as { n: number }).n, 0);
    assert.equal(
      (check.prepare('SELECT COUNT(*) AS n FROM scheduled_recovery_jobs_v3 WHERE session_id=?').get(session.id) as { n: number }).n,
      0,
    );
    assert.equal(
      (check.prepare('SELECT run_id FROM automation_occurrences_v3 WHERE id=?').get('occurrence-delete') as { run_id: string | null })
        .run_id,
      record.id,
      '自动化发生记录保留原 run_id，历史可据此显示 runMissing',
    );
    check.close();
  });

  test('孤儿巡检区分可动作与仅提示', () => {
    const dbPath = tempPath('mh-maintain-orphans-');
    new Store(dbPath).close();
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE IF NOT EXISTS organization_contracts_v1 (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, work_order_id TEXT NOT NULL,
      team_cycle_id TEXT, role_id TEXT NOT NULL, run_id TEXT, status TEXT NOT NULL,
      record TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    db.prepare(
      'INSERT INTO approval_requests(id,session_id,tenant_id,name,summary,args,created_at,expires_at,decided_at,decision,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    ).run('approval-orphan', 'ghost-session', 'default', 'write_file', null, '{}', 1, 2, null, null, null);
    db.prepare(
      'INSERT INTO scheduled_recovery_jobs_v3(id,session_id,run_id,principal_role,tenant_id,due_at,state,attempts,created_at,updated_at,last_error) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    ).run('recovery-orphan', 'ghost-session', 'ghost-run', 'admin', 'default', 1, 'pending', 0, 1, 1, null);
    db.prepare(
      'INSERT INTO automation_occurrences_v3(id,automation_id,tenant_id,occurrence_key,due_at,state,reason,run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run('occurrence-orphan', 'automation-orphan', 'default', 'key-orphan', 1, 'completed', null, 'ghost-run', 1, 1);
    db.prepare(
      'INSERT INTO organization_contracts_v1(id,tenant_id,work_order_id,team_cycle_id,role_id,run_id,status,record,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run('contract-orphan', 'default', 'work-orphan', 'cycle-orphan', 'role-orphan', 'ghost-run', 'delivered', '{}', 1, 1);

    assert.deepEqual(auditOrphans(db), {
      actionable: { approvalRequests: 1, recoveryJobs: 1 },
      informational: { automationRunRefs: 1, organizationContractRunRefs: 1 },
    });
    db.close();
  });

  test('运行明细清删 helper 覆盖统一表清单', () => {
    const db = new Database(':memory:');
    const runId = 'run-shared-cleanup';
    for (const table of RUN_DETAIL_TABLES) {
      const reservation = table === 'run_budget_reservations_v2' || table === 'run_token_reservations_v2';
      db.exec(`CREATE TABLE "${table}" (run_id TEXT${reservation ? ', parent_id TEXT' : ''})`);
      db.prepare(`INSERT INTO "${table}" (run_id${reservation ? ', parent_id' : ''}) VALUES (${reservation ? '?,?' : '?'})`).run(
        ...(reservation ? [runId, runId] : [runId]),
      );
    }

    const result = deleteRunDetailRows(db, [runId]);
    assert.equal(result.runs, 1);
    assert.deepEqual(Object.keys(result.rows).sort(), [...RUN_DETAIL_TABLES].sort());
    for (const table of RUN_DETAIL_TABLES) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n, 0, `${table} 应被统一清空`);
    }
    db.close();
  });
});
