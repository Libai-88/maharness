import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupTenantWorkspace, listTenantBackups } from '../tenant-backup';
import {
  copyArchiveToLocalDir,
  dryRunArchiveRestore,
  restoreTenantArchive,
  verifyTenantArchive,
  writeEncryptedTenantArchive,
} from '../tenant-backup-archive';
import {
  deleteTenantBackupPlan,
  listTenantArchives,
  readTenantBackupPlans,
  TenantBackupScheduler,
  upsertTenantBackupPlan,
} from '../tenant-backup-scheduler';
import { tenantSandboxPath } from '../tenant-workspace';

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'maharness-tenant-backup-'));
}

describe('租户工作区加密归档与恢复', () => {
  test('口令加密归档：校验、改密拒解、篡改拒解、恢复前安全快照', () => {
    const root = workspace();
    try {
      const base = join(root, 'ws');
      const dataDir = join(root, 'data');
      const sandbox = tenantSandboxPath(base, 't1');
      mkdirSync(join(sandbox, 'src'), { recursive: true });
      writeFileSync(join(sandbox, 'src', 'a.txt'), 'hello-archive', 'utf8');
      writeFileSync(join(sandbox, 'b.md'), '# backup', 'utf8');
      const snap = backupTenantWorkspace({ base, dataDir, tenantId: 't1', now: 1000 });
      const info = writeEncryptedTenantArchive({
        backupDir: snap.dir,
        dataDir,
        tenantId: 't1',
        secret: { passphrase: 'p@ss-1234' },
        now: 2000,
      });
      assert.equal(info.entryCount, 2);
      assert.match(info.sha256, /^[0-9a-f]{64}$/);
      const verified = verifyTenantArchive(info.file, { passphrase: 'p@ss-1234' });
      assert.equal(verified.ok, true);
      assert.equal(verified.header.kdf, 'scrypt');
      assert.throws(() => verifyTenantArchive(info.file, { passphrase: 'wrong' }), /口令|篡改/);

      const tampered = join(dataDir, 'tenant-archives', 't1');
      const copy = join(tampered, 'tampered.mhb');
      const buf = readFileSync(info.file);
      buf[buf.length - 1] ^= 0xff;
      writeFileSync(copy, buf);
      assert.throws(() => verifyTenantArchive(copy, { passphrase: 'p@ss-1234' }), /篡改|损坏/);

      writeFileSync(join(sandbox, 'src', 'a.txt'), 'new-content-before-restore', 'utf8');
      const plan = dryRunArchiveRestore({ file: info.file, base, dataDir, secret: { passphrase: 'p@ss-1234' } });
      assert.equal(plan.targetExists, true);
      assert.equal(plan.requiresSafetySnapshot, true);
      assert.equal(plan.tenantId, 't1');
      assert.ok(plan.warnings.length >= 1);

      const restored = restoreTenantArchive({
        file: info.file,
        base,
        dataDir,
        secret: { passphrase: 'p@ss-1234' },
        now: 3000,
      });
      assert.equal(restored.restoredFiles, 2);
      assert.ok(restored.safetyBackup && existsSync(join(restored.safetyBackup, 'workspace', 'src', 'a.txt')));
      assert.equal(readFileSync(join(sandbox, 'src', 'a.txt'), 'utf8'), 'hello-archive');
      assert.ok(listTenantBackups(dataDir).some((item) => item.createdAt === 1000));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('本机主密钥归档与其它盘目录复制，拒绝云地址', () => {
    const root = workspace();
    try {
      const base = join(root, 'ws');
      const dataDir = join(root, 'data');
      const sandbox = tenantSandboxPath(base, 'default');
      mkdirSync(sandbox, { recursive: true });
      writeFileSync(join(sandbox, 'x.txt'), 'key-archive', 'utf8');
      const snap = backupTenantWorkspace({ base, dataDir, tenantId: 'default', now: 1000 });
      const key = randomBytes(32);
      const info = writeEncryptedTenantArchive({
        backupDir: snap.dir,
        dataDir,
        tenantId: 'default',
        secret: { key },
        now: 2000,
      });
      assert.equal(info.header.kdf, 'key');
      assert.throws(() => verifyTenantArchive(info.file, { key: randomBytes(32) }), /主密钥/);
      assert.equal(verifyTenantArchive(info.file, { key }).ok, true);
      const otherDrive = join(root, 'archive-usb');
      const copied = copyArchiveToLocalDir({ file: info.file, targetDir: otherDrive });
      assert.ok(existsSync(join(otherDrive, info.file.split(/[\\/]/).pop() as string)));
      assert.equal(copied.sha256, info.sha256);
      assert.throws(() => copyArchiveToLocalDir({ file: info.file, targetDir: 'https://example.com/backup' }), /云|绝对路径/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('定时计划：到点执行、保留策略裁剪旧归档、失败记录诊断', async () => {
    const root = workspace();
    try {
      const base = join(root, 'ws');
      const dataDir = join(root, 'data');
      const sandbox = tenantSandboxPath(base, 't2');
      mkdirSync(sandbox, { recursive: true });
      writeFileSync(join(sandbox, 'data.txt'), 'scheduled', 'utf8');
      const plan = upsertTenantBackupPlan(dataDir, { tenantId: 't2', intervalMinutes: 5, keep: 2 }, 1000);
      assert.equal(plan.enabled, true);
      assert.equal(plan.nextRunAt, 1000);
      assert.equal(readTenantBackupPlans(dataDir).length, 1);
      const key = randomBytes(32);
      const scheduler = new TenantBackupScheduler({ base, dataDir, key: () => key });
      await scheduler.tick(1000);
      let plans = readTenantBackupPlans(dataDir);
      assert.equal(plans[0].lastStatus, 'ok');
      assert.equal(plans[0].nextRunAt, 1000 + 5 * 60_000);
      assert.equal(listTenantArchives(dataDir, 't2').length, 1);
      await scheduler.tick(1000 + 5 * 60_000);
      await scheduler.tick(1000 + 10 * 60_000);
      assert.equal(listTenantArchives(dataDir, 't2').length, 2);
      plans = readTenantBackupPlans(dataDir);
      assert.equal(plans[0].history.length, 3);
      assert.equal(plans[0].history[2].pruned, 1);

      const noKeyScheduler = new TenantBackupScheduler({
        base,
        dataDir,
        key: () => undefined,
        now: () => 1000 + 15 * 60_000,
      });
      await noKeyScheduler.tick(1000 + 15 * 60_000);
      const failed = readTenantBackupPlans(dataDir)[0];
      assert.equal(failed.lastStatus, 'error');
      assert.match(failed.lastError ?? '', /主密钥/);
      assert.equal(deleteTenantBackupPlan(dataDir, plan.id), true);
      assert.equal(readTenantBackupPlans(dataDir).length, 0);
      scheduler.shutdown();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('归档 sha256 与内容绑定', () => {
    const root = workspace();
    try {
      const base = join(root, 'ws');
      const dataDir = join(root, 'data');
      mkdirSync(tenantSandboxPath(base, 't3'), { recursive: true });
      writeFileSync(join(tenantSandboxPath(base, 't3'), 'f.txt'), 'abc', 'utf8');
      const snap = backupTenantWorkspace({ base, dataDir, tenantId: 't3', now: 1 });
      const info = writeEncryptedTenantArchive({ backupDir: snap.dir, dataDir, tenantId: 't3', secret: { passphrase: 'x' }, now: 1 });
      const digest = createHash('sha256').update(readFileSync(info.file)).digest('hex');
      assert.equal(info.sha256, digest);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
