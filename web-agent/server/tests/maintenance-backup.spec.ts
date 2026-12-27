/**
 * server/tests/maintenance-backup.spec.ts —— 备份恢复中心 P1 后端回归：
 * 人工备份/校验/下载/删除、暂存恢复+重启生效+安全快照、迁移备份与数据目录占用、损坏备份与高版本备份拒绝。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { MaintenanceBackupVerify, MaintenanceDbStatus, MaintenancePendingRestore } from '../../contracts/api';

const webAgentRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'mh-maintenance-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
const workspaceDir = join(tmp, 'project', 'maintenance-app');
for (const dir of [dataDir, pluginsDir, workspaceDir]) mkdirSync(dir, { recursive: true });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

const PORT = await freePort();
process.env.AGENT_ROOT = webAgentRoot;
process.env.PORT = String(PORT);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = workspaceDir;
process.env.MAHARNESS_SECRET_KEY_ACL = '0';

const { startServer } = await import('../index');
const { deleteBackup } = await import('../maintenance/backup-service');
const base = `http://127.0.0.1:${PORT}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;
let beforeSessionId = '';
let afterSessionId = '';
let backupA = { name: '', kind: '', sizeBytes: 0, modifiedAt: 0 };

async function jsonOf<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function sendJson(path: string, method: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function restartServer(): Promise<void> {
  await started?.close();
  started = await startServer();
}

async function createBackupViaApi(): Promise<{ name: string; kind: string; sizeBytes: number; modifiedAt: number }> {
  const res = await sendJson('/api/maintenance/db/backup', 'POST', {});
  assert.equal(res.status, 200);
  const data = await jsonOf<{ ok: boolean; name: string; backup: typeof backupA }>(res);
  assert.equal(data.ok, true);
  assert.equal(data.backup.name, data.name);
  return data.backup;
}

function liveServer(): NonNullable<typeof started> {
  assert.ok(started, 'test server should be started');
  return started;
}

async function statusSnapshot(): Promise<MaintenanceDbStatus> {
  const res = await fetch(`${base}/api/maintenance/db`);
  assert.equal(res.status, 200);
  return jsonOf<MaintenanceDbStatus>(res);
}

before(async () => {
  started = await startServer();
  const session = started.store.createSession('m', 'p', 'default');
  beforeSessionId = session.id;
  started.store.addMessage({ sessionId: session.id, role: 'user', content: 'before-state' });
  backupA = await createBackupViaApi();
  const later = started.store.createSession('m', 'p', 'default');
  afterSessionId = later.id;
  started.store.addMessage({ sessionId: later.id, role: 'user', content: 'after-state' });
});

after(async () => {
  await started?.close();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('备份恢复中心（Wave 5.0 P1）', () => {
  test('状态聚合返回完整性/策略/库统计/存储分类与迁移前备份', async () => {
    const dbFile = liveServer().kernel.paths.dbFile;
    const migrationPath = `${dbFile}.pre-v2-1700000000000-test.sqlite`;
    copyFileSync(dbFile, migrationPath);
    writeFileSync(`${migrationPath}.config.json`, '{}');
    const snapshot = await statusSnapshot();
    assert.equal(snapshot.schemaVersion, 30);
    assert.equal(snapshot.latestSchemaVersion, 30);
    assert.equal(snapshot.integrityOk, true);
    assert.deepEqual(snapshot.issues, []);
    assert.equal(snapshot.backupPolicy.autoKeep, 7);
    assert.equal(snapshot.backupPolicy.manualKeep, 10);
    assert.equal(snapshot.backupPolicy.safetyKeep, 5);
    assert.ok(snapshot.backups.some((b) => b.name === backupA.name));
    assert.ok(snapshot.database.sizeBytes > 0);
    assert.ok(snapshot.database.pageSize > 0);
    assert.ok(snapshot.database.tables.some((t) => t.name === 'sessions'));
    assert.deepEqual(
      snapshot.storage.categories.map((c) => c.key),
      ['database', 'backups', 'tenant-backups', 'migration-backups', 'other'],
    );
    assert.ok(snapshot.storage.totalBytes > 0);
    assert.ok(Array.isArray(snapshot.storage.topEntries));
    assert.ok(['ok', 'warning', 'critical', 'unknown'].includes(snapshot.storage.disk.status));
    assert.ok(snapshot.migrationBackups.count >= 1);
    const latestMigration = snapshot.migrationBackups.latest;
    assert.ok(latestMigration);
    assert.equal(latestMigration.name, `${'agent.db'}.pre-v2-1700000000000-test.sqlite`);
    assert.equal(latestMigration.hasConfig, true);
    assert.equal(snapshot.pendingRestore, null);
    rmSync(migrationPath, { force: true });
    rmSync(`${migrationPath}.config.json`, { force: true });
  });

  test('校验/下载/删除确认与未知或损坏备份拒绝', async () => {
    const verifyRes = await sendJson(`/api/maintenance/db/backups/${encodeURIComponent(backupA.name)}/verify`, 'POST', {});
    assert.equal(verifyRes.status, 200);
    const verified = await jsonOf<MaintenanceBackupVerify>(verifyRes);
    assert.equal(verified.ok, true);
    assert.equal(verified.schemaVersion, 30);
    assert.equal(verified.sessions, 1);
    assert.equal(verified.messages, 1);
    const backupPath = join(dataDir, 'backups', backupA.name);
    const expectedHash = createHash('sha256').update(readFileSync(backupPath)).digest('hex');
    assert.equal(verified.checksum, expectedHash);

    const download = await fetch(`${base}/api/maintenance/db/backups/${encodeURIComponent(backupA.name)}/download`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition')?.includes(backupA.name), true);
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert.deepEqual(downloaded, readFileSync(backupPath));

    assert.equal((await fetch(`${base}/api/maintenance/db/backups/not-a-backup.db/download`)).status, 400);
    const deleteNoConfirm = await sendJson(`/api/maintenance/db/backups/${encodeURIComponent(backupA.name)}`, 'DELETE', {});
    assert.equal(deleteNoConfirm.status, 400);
    assert.equal((await jsonOf<{ code: string }>(deleteNoConfirm)).code, 'CONFIRM_REQUIRED');

    const second = await createBackupViaApi();
    const deleted = await sendJson(`/api/maintenance/db/backups/${encodeURIComponent(second.name)}`, 'DELETE', { confirm: true });
    assert.equal(deleted.status, 200);
    assert.equal((await jsonOf<{ ok: boolean }>(deleted)).ok, true);
    assert.equal(existsSync(join(dataDir, 'backups', second.name)), false);

    const badName = 'agent-2026-02-01T00-00-00-000-manual.db';
    writeFileSync(join(dataDir, 'backups', badName), 'not-a-sqlite-file');
    const badVerify = await sendJson(`/api/maintenance/db/backups/${badName}/verify`, 'POST', {});
    const badResult = await jsonOf<{ ok: boolean; issues: string[] }>(badVerify);
    assert.equal(badResult.ok, false);
    assert.ok(badResult.issues.length > 0);
    const badRestore = await sendJson('/api/maintenance/db/restore', 'POST', { name: badName, confirm: true });
    assert.equal(badRestore.status, 422);
    assert.equal((await jsonOf<{ code: string }>(badRestore)).code, 'BACKUP_INVALID');
    assert.equal((await statusSnapshot()).pendingRestore, null);
    rmSync(join(dataDir, 'backups', badName), { force: true });
  });

  test('来自更高 schema 版本的备份被拒绝暂存', async () => {
    const futureName = 'agent-2026-02-02T00-00-00-000-manual.db';
    const futurePath = join(dataDir, 'backups', futureName);
    copyFileSync(join(dataDir, 'backups', backupA.name), futurePath);
    const db = new Database(futurePath);
    db.pragma(`user_version = ${liveServer().store.schemaVersion + 5}`);
    db.close();
    const verify = await sendJson(`/api/maintenance/db/backups/${futureName}/verify`, 'POST', {});
    const verified = await jsonOf<MaintenanceBackupVerify>(verify);
    assert.equal(verified.ok, true);
    assert.equal(verified.schemaVersion, liveServer().store.schemaVersion + 5);
    const restore = await sendJson('/api/maintenance/db/restore', 'POST', { name: futureName, confirm: true });
    assert.equal(restore.status, 409);
    assert.equal((await jsonOf<{ code: string }>(restore)).code, 'BACKUP_SCHEMA_AHEAD');
    assert.equal((await statusSnapshot()).pendingRestore, null);
    rmSync(futurePath, { force: true });
  });

  test('暂存恢复需要确认、保护待恢复引用、可取消，重启后原子生效', async () => {
    const missingConfirm = await sendJson('/api/maintenance/db/restore', 'POST', { name: backupA.name });
    assert.equal(missingConfirm.status, 400);
    assert.equal((await jsonOf<{ code: string }>(missingConfirm)).code, 'CONFIRM_REQUIRED');

    const staged = await sendJson('/api/maintenance/db/restore', 'POST', { name: backupA.name, confirm: true });
    assert.equal(staged.status, 200);
    const stagedBody = await jsonOf<{ ok: boolean; pendingRestore: MaintenancePendingRestore }>(staged);
    assert.equal(stagedBody.pendingRestore.backupName, backupA.name);
    assert.match(stagedBody.pendingRestore.sha256, /^[0-9a-f]{64}$/);
    const safetyBackup = stagedBody.pendingRestore.safetyBackup;
    assert.match(safetyBackup, /-pre-restore\.db$/);

    const pendingStatus = await statusSnapshot();
    assert.ok(pendingStatus.pendingRestore);
    assert.equal(pendingStatus.pendingRestore.backupName, backupA.name);
    assert.ok(pendingStatus.backups.some((b) => b.name === safetyBackup));
    assert.equal(pendingStatus.lastRestore, null);

    const again = await sendJson('/api/maintenance/db/restore', 'POST', { name: backupA.name, confirm: true });
    assert.equal(again.status, 409);
    assert.equal((await jsonOf<{ code: string }>(again)).code, 'RESTORE_ALREADY_PENDING');
    const deleteTarget = await sendJson(`/api/maintenance/db/backups/${encodeURIComponent(backupA.name)}`, 'DELETE', { confirm: true });
    assert.equal(deleteTarget.status, 409);
    assert.equal((await jsonOf<{ code: string }>(deleteTarget)).code, 'BACKUP_IN_USE');
    const deleteSafety = await sendJson(`/api/maintenance/db/backups/${encodeURIComponent(safetyBackup)}`, 'DELETE', { confirm: true });
    assert.equal(deleteSafety.status, 409);

    const cancel = await sendJson('/api/maintenance/db/restore/cancel', 'POST', {});
    assert.equal(cancel.status, 200);
    assert.equal((await jsonOf<{ canceled: boolean }>(cancel)).canceled, true);
    assert.equal((await statusSnapshot()).pendingRestore, null);

    const stagedAgain = await sendJson('/api/maintenance/db/restore', 'POST', { name: backupA.name, confirm: true });
    assert.equal(stagedAgain.status, 200);
    const pendingAgain = await jsonOf<{ pendingRestore: MaintenancePendingRestore }>(stagedAgain);
    await restartServer();

    const server = liveServer();
    assert.ok(server.store.getSession(beforeSessionId));
    assert.equal(server.store.getSession(afterSessionId), undefined);
    const afterStatus = await statusSnapshot();
    assert.equal(afterStatus.pendingRestore, null);
    const lastRestore = afterStatus.lastRestore;
    assert.ok(lastRestore);
    assert.equal(lastRestore.status, 'applied');
    assert.equal(lastRestore.backupName, backupA.name);
    assert.equal(lastRestore.safetyBackup, pendingAgain.pendingRestore.safetyBackup);
    assert.ok(afterStatus.restoreHistory.some((entry) => entry.status === 'applied' && entry.backupName === backupA.name));
    assert.ok(afterStatus.backups.some((b) => b.name === pendingAgain.pendingRestore.safetyBackup));
  });

  test('有活跃任务运行时拒绝暂存恢复（ACTIVE_RUNS）', async () => {
    const server = liveServer();
    const marker = {
      abort: new AbortController(),
      promise: Promise.resolve(),
      record: {},
    };
    server.runs.active.set('active-run-test', marker as never);
    try {
      const res = await sendJson('/api/maintenance/db/restore', 'POST', { name: backupA.name, confirm: true });
      assert.equal(res.status, 409);
      assert.equal((await jsonOf<{ code: string }>(res)).code, 'ACTIVE_RUNS');
      assert.equal((await statusSnapshot()).pendingRestore, null);
    } finally {
      server.runs.active.delete('active-run-test');
    }
  });

  test('人工备份超过保留上限时按最旧优先轮转并保留最近 10 份', async () => {
    const { createManualBackup } = await import('../maintenance/backup-service');
    const { listBackupEntries } = await import('../maintenance/backup-inspect');
    const isolatedDir = mkdtempSync(join(tmpdir(), 'mh-backup-rotate-'));
    const fakeDbFile = join(isolatedDir, 'agent.db');
    const template = join(dataDir, 'backups', backupA.name);
    copyFileSync(template, fakeDbFile);
    const names: string[] = [];
    const store = {
      schemaVersion: 30,
      vacuum() {},
      backupTo: async (target: string) => {
        copyFileSync(template, target);
      },
    };
    try {
      for (let index = 0; index < 11; index += 1) {
        const created = await createManualBackup(store, fakeDbFile);
        names.push(created.name);
      }
      const manualEntries = listBackupEntries(fakeDbFile).filter((entry) => entry.kind === 'manual');
      assert.equal(manualEntries.length, 10);
      assert.equal(existsSync(join(isolatedDir, 'backups', names[0])), false);
      assert.ok(manualEntries.every((entry) => names.slice(1).includes(entry.name)));
    } finally {
      rmSync(isolatedDir, { recursive: true, force: true });
    }
  });

  test('删除备份底线：必须确认、禁止路径穿越、至少保留最后一份', () => {
    const isolatedDir = mkdtempSync(join(tmpdir(), 'mh-backup-guard-'));
    const dbFile = join(isolatedDir, 'agent.db');
    const backupsDir = join(isolatedDir, 'backups');
    mkdirSync(backupsDir, { recursive: true });
    const name = 'agent-2026-01-01T00-00-00-000-manual.db';
    writeFileSync(join(backupsDir, name), 'x');
    try {
      assert.throws(
        () => deleteBackup(dbFile, name, false),
        (error: { code?: string }) => error.code === 'CONFIRM_REQUIRED',
      );
      assert.throws(
        () => deleteBackup(dbFile, '../agent.db', true),
        (error: { code?: string }) => error.code === 'INVALID_BACKUP_NAME',
      );
      assert.throws(
        () => deleteBackup(dbFile, name, true),
        (error: { code?: string }) => error.code === 'LAST_BACKUP',
      );
      const second = 'agent-2026-01-02T00-00-00-000-manual.db';
      writeFileSync(join(backupsDir, second), 'y');
      assert.deepEqual(deleteBackup(dbFile, name, true), { ok: true, name });
      assert.equal(existsSync(join(backupsDir, name)), false);
    } finally {
      rmSync(isolatedDir, { recursive: true, force: true });
    }
  });
});
