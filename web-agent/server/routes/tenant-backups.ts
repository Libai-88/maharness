/** server/routes/tenant-backups.ts —— 租户工作区备份/恢复、加密归档、定时计划与其它盘归档（挂在 /api/maintenance 鉴权下）。 */
import type { Express, Response } from 'express';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ServerLifecycle } from '../lifecycle';
import { auditSecurityAction } from '../http/audit-actions';
import type { Store } from '../db';
import { backupTenantWorkspace, listTenantBackups, restoreTenantWorkspace } from '../tenant-backup';
import { tenantSandboxPath } from '../tenant-workspace';
import {
  copyArchiveToLocalDir,
  dryRunArchiveRestore,
  restoreTenantArchive,
  verifyTenantArchive,
  writeEncryptedTenantArchive,
  type ArchiveSecret,
} from '../tenant-backup-archive';
import {
  deleteTenantBackupPlan,
  listTenantArchives,
  readTenantBackupPlans,
  runScheduledTenantBackup,
  TenantBackupScheduler,
  upsertTenantBackupPlan,
  type TenantBackupPlanInput,
} from '../tenant-backup-scheduler';

export interface TenantBackupRouteOptions {
  base: string;
  dataDir: string;
  masterKey?: Buffer;
  lifecycle: ServerLifecycle;
}

type TenantBackupContext = TenantBackupRouteOptions & { store: Store };

const STATUS_BY_CODE: Record<string, number> = {
  INVALID_INPUT: 400,
  INVALID_PLAN: 400,
  CONFIRM_REQUIRED: 400,
  ARCHIVE_SECRET_REQUIRED: 400,
  MASTER_KEY_UNAVAILABLE: 409,
  NOT_FOUND: 404,
  INVALID_PATH: 400,
};

function fail(res: Response, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: unknown }).code;
  const status = typeof code === 'string' ? (STATUS_BY_CODE[code] ?? 500) : 500;
  res.status(status).json({ error: err.message, ...(typeof code === 'string' ? { code } : {}) });
}

function bad(message: string, code = 'INVALID_INPUT'): Error {
  return Object.assign(new Error(message), { code });
}

function secretOf(body: Record<string, unknown>, masterKey?: Buffer): ArchiveSecret {
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
  if (passphrase) return { passphrase };
  if (masterKey) return { key: masterKey };
  throw bad('需要提供归档口令，或先配置本机主密钥', 'ARCHIVE_SECRET_REQUIRED');
}

function assertInside(rootDir: string, file: string): string {
  const root = resolve(rootDir);
  const full = resolve(file);
  if (full !== root && !full.startsWith(`${root}\\`) && !full.startsWith(`${root}/`)) throw bad('路径不在允许的备份目录内', 'INVALID_PATH');
  if (!existsSync(full)) throw bad('目标不存在', 'NOT_FOUND');
  return full;
}

function registerReadRoutes(app: Express, opts: TenantBackupRouteOptions): void {
  app.get('/api/maintenance/workspaces', (_req, res) => {
    try {
      const backups = listTenantBackups(opts.dataDir);
      const plans = readTenantBackupPlans(opts.dataDir);
      const archiveMap: Record<string, ReturnType<typeof listTenantArchives>> = {};
      for (const plan of plans) archiveMap[plan.tenantId] = listTenantArchives(opts.dataDir, plan.tenantId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        backups,
        plans,
        archivesByTenant: archiveMap,
        masterKeyAvailable: !!opts.masterKey,
        backupRoot: join(opts.dataDir, 'tenant-backups'),
        archiveRoot: join(opts.dataDir, 'tenant-archives'),
      });
    } catch (error) {
      fail(res, error);
    }
  });
}

function registerArchiveRoutes(app: Express, opts: TenantBackupContext): void {
  app.post('/api/maintenance/workspaces/snapshot', (req, res) => {
    try {
      const tenantId = String(req.body?.tenantId ?? '').trim();
      if (!tenantId) throw bad('tenantId 不能为空');
      const result = backupTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, tenantId });
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/maintenance/workspaces/archive', (req, res) => {
    try {
      const tenantId = String(req.body?.tenantId ?? '').trim();
      if (!tenantId) throw bad('tenantId 不能为空');
      const secret = secretOf(req.body ?? {}, opts.masterKey);
      const snap = backupTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, tenantId });
      try {
        const info = writeEncryptedTenantArchive({ backupDir: snap.dir, dataDir: opts.dataDir, tenantId, secret });
        res.json({ ...info, tenantId });
      } finally {
        rmSync(snap.dir, { recursive: true, force: true });
      }
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/maintenance/workspaces/archives/verify', (req, res) => {
    try {
      const file = assertInside(join(opts.dataDir, 'tenant-archives'), String(req.body?.file ?? ''));
      const info = verifyTenantArchive(file, secretOf(req.body ?? {}, opts.masterKey));
      res.json({ ok: info.ok, header: info.header, entryCount: info.entryCount, bytes: info.bytes, sha256: info.sha256 });
    } catch (error) {
      fail(res, error);
    }
  });
}

function archiveSecretAndFile(
  body: Record<string, unknown>,
  opts: TenantBackupContext,
): { file: string; secret: ArchiveSecret; tenantId?: string } {
  return {
    file: assertInside(join(opts.dataDir, 'tenant-archives'), String(body?.file ?? '')),
    secret: secretOf(body ?? {}, opts.masterKey),
    ...(typeof body?.tenantId === 'string' && body.tenantId ? { tenantId: body.tenantId } : {}),
  };
}

function registerRestoreInspectRoutes(app: Express, opts: TenantBackupContext): void {
  app.post('/api/maintenance/workspaces/archives/restore-plan', (req, res) => {
    try {
      const { file, secret, tenantId } = archiveSecretAndFile(req.body ?? {}, opts);
      res.json(dryRunArchiveRestore({ file, base: opts.base, dataDir: opts.dataDir, secret, tenantId }));
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/maintenance/workspaces/archives/restore', (req, res) => {
    try {
      if (req.body?.confirm !== true) throw bad('需要确认恢复操作', 'CONFIRM_REQUIRED');
      const { file, secret, tenantId } = archiveSecretAndFile(req.body ?? {}, opts);
      const result = restoreTenantArchive({ file, base: opts.base, dataDir: opts.dataDir, secret, tenantId });
      auditSecurityAction(opts.store, { capability: 'tenant-backup.restore', object: `${result.tenantId}:${result.restoredFiles}` });
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/maintenance/workspaces/archives/copy', (req, res) => {
    try {
      const file = assertInside(join(opts.dataDir, 'tenant-archives'), String(req.body?.file ?? ''));
      const targetDir = String(req.body?.targetDir ?? '').trim();
      if (!targetDir) throw bad('targetDir 不能为空');
      res.json(copyArchiveToLocalDir({ file, targetDir }));
    } catch (error) {
      fail(res, error);
    }
  });
}

function registerSnapshotRestore(app: Express, opts: TenantBackupContext): void {
  app.post('/api/maintenance/workspaces/snapshots/restore', (req, res) => {
    try {
      if (req.body?.confirm !== true) throw bad('需要确认恢复操作', 'CONFIRM_REQUIRED');
      const backupDir = assertInside(join(opts.dataDir, 'tenant-backups'), String(req.body?.backupDir ?? ''));
      const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as { tenantId?: string };
      const tenantId = typeof req.body?.tenantId === 'string' && req.body.tenantId ? req.body.tenantId : manifest.tenantId;
      if (!tenantId) throw bad('快照缺少租户信息');
      const resolvedTenant = tenantId;
      let safetyBackup: string | undefined;
      if (existsSync(tenantSandboxPath(opts.base, resolvedTenant))) {
        safetyBackup = backupTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, tenantId: resolvedTenant }).dir;
      }
      const result = restoreTenantWorkspace({ base: opts.base, dataDir: opts.dataDir, backupDir, tenantId: resolvedTenant });
      auditSecurityAction(opts.store, { capability: 'tenant-backup.snapshot.restore', object: resolvedTenant });
      res.json({ ...result, tenantId: resolvedTenant, ...(safetyBackup ? { safetyBackup } : {}) });
    } catch (error) {
      fail(res, error);
    }
  });
}

function registerPlanRoutes(app: Express, opts: TenantBackupRouteOptions): void {
  app.post('/api/maintenance/workspaces/plans', (req, res) => {
    try {
      const body = req.body ?? {};
      const input: TenantBackupPlanInput = {
        id: typeof body.id === 'string' ? body.id : undefined,
        tenantId: String(body.tenantId ?? ''),
        intervalMinutes: Number(body.intervalMinutes),
        keep: Number(body.keep),
        enabled: body.enabled === undefined ? undefined : body.enabled === true,
      };
      res.json(upsertTenantBackupPlan(opts.dataDir, input));
    } catch (error) {
      fail(res, error);
    }
  });

  app.delete('/api/maintenance/workspaces/plans/:id', (req, res) => {
    try {
      if (!deleteTenantBackupPlan(opts.dataDir, req.params.id)) throw bad('备份计划不存在', 'NOT_FOUND');
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  app.post('/api/maintenance/workspaces/plans/:id/run', (req, res) => {
    try {
      const plan = readTenantBackupPlans(opts.dataDir).find((item) => item.id === req.params.id);
      if (!plan) throw bad('备份计划不存在', 'NOT_FOUND');
      const result = runScheduledTenantBackup({ base: opts.base, dataDir: opts.dataDir, plan, key: opts.masterKey });
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });
}

function attachScheduler(opts: TenantBackupRouteOptions): TenantBackupScheduler {
  const scheduler = new TenantBackupScheduler({
    base: opts.base,
    dataDir: opts.dataDir,
    key: () => opts.masterKey,
  });
  scheduler.startPolling();
  opts.lifecycle.defer(() => scheduler.shutdown());
  return scheduler;
}

export function registerTenantBackupRoutes(app: Express, store: Store, opts: TenantBackupRouteOptions): void {
  const ctx: TenantBackupContext = { ...opts, store };
  const scheduler = attachScheduler(ctx);
  registerReadRoutes(app, ctx);
  registerArchiveRoutes(app, ctx);
  registerRestoreInspectRoutes(app, ctx);
  registerSnapshotRestore(app, ctx);
  registerPlanRoutes(app, ctx);
  void scheduler;
}
