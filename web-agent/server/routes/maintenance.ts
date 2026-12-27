/** server/routes/maintenance.ts —— 备份恢复中心与数据运维 API（仅管理员，路由已挂 requireAdmin）。 */
import type { Express, Response } from 'express';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { Store } from '../db';
import type { ServerLifecycle } from '../lifecycle';
import { AUTO_BACKUP_KEEP, MANUAL_BACKUP_KEEP, SAFETY_BACKUP_KEEP, backupPath, isBackupName } from '../maintenance/backup-names';
import {
  buildMigrationSummary,
  listBackupEntries,
  listMigrationBackups,
  readPendingRestore,
  readRestoreHistory,
  verifyBackupFile,
} from '../maintenance/backup-inspect';
import { cancelRestore, createManualBackup, deleteBackup, stageRestore } from '../maintenance/backup-service';
import { buildDatabaseUsage, buildStorageReport } from '../maintenance/storage-report';
import { auditSecurityAction } from '../http/audit-actions';

interface MaintenanceRouteOptions {
  activeRuns?: () => number;
}

interface MaintenanceContext {
  app: Express;
  store: Store;
  dbFile: string;
  lifecycle: ServerLifecycle;
  activeRuns: () => number;
  beginMutation: (res: Response) => boolean;
  endMutation: () => void;
  track: <T>(promise: Promise<T>) => Promise<T>;
}

const STATUS_BY_CODE: Record<string, number> = {
  INVALID_BACKUP_NAME: 400,
  CONFIRM_REQUIRED: 400,
  BACKUP_NOT_FOUND: 404,
  BACKUP_INVALID: 422,
  BACKUP_SCHEMA_AHEAD: 409,
  BACKUP_IN_USE: 409,
  LAST_BACKUP: 409,
  RESTORE_ALREADY_PENDING: 409,
  ACTIVE_RUNS: 409,
  MAINTENANCE_BUSY: 409,
  BACKUP_CREATE_FAILED: 500,
};

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function sendMaintenanceError(res: Response, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (err as { code?: unknown }).code;
  const safeCode = typeof code === 'string' ? code : undefined;
  const details = (err as { details?: unknown }).details;
  const status = (safeCode && STATUS_BY_CODE[safeCode]) || 500;
  res.status(status).json({
    error: err.message,
    ...(safeCode ? { code: safeCode } : {}),
    ...(details === undefined ? {} : { details }),
  });
}

function confirmGiven(body: unknown, query: unknown): boolean {
  const bodyConfirm = !!body && typeof body === 'object' && (body as { confirm?: unknown }).confirm === true;
  const queryConfirm = !!query && typeof query === 'object' && (query as { confirm?: unknown }).confirm === 'true';
  return bodyConfirm || queryConfirm;
}

function registerStatusRoute(ctx: MaintenanceContext): void {
  ctx.app.get('/api/maintenance/db', (_req, res) => {
    try {
      const issues = ctx.store.integrityCheck();
      const history = readRestoreHistory(ctx.dbFile);
      const migrationItems = listMigrationBackups(ctx.dbFile);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        schemaVersion: ctx.store.schemaVersion,
        latestSchemaVersion: Store.DB_SCHEMA_VERSION,
        integrityOk: issues.length === 0,
        issues,
        backups: listBackupEntries(ctx.dbFile),
        pendingRestore: readPendingRestore(ctx.dbFile),
        lastRestore: history[0] ?? null,
        restoreHistory: history.slice(0, 5),
        migrationBackups: { ...buildMigrationSummary(migrationItems), items: migrationItems.slice(0, 5) },
        backupPolicy: { autoKeep: AUTO_BACKUP_KEEP, manualKeep: MANUAL_BACKUP_KEEP, safetyKeep: SAFETY_BACKUP_KEEP },
        database: buildDatabaseUsage(ctx.store.maintenanceStats(ctx.dbFile), ctx.dbFile),
        storage: buildStorageReport(ctx.dbFile, dirname(ctx.dbFile)),
      });
    } catch (error) {
      sendMaintenanceError(res, error);
    }
  });
}

function registerBackupReadRoutes(ctx: MaintenanceContext): void {
  ctx.app.get('/api/maintenance/db/backups/:name/download', (req, res) => {
    try {
      const name = req.params.name;
      const target = backupPath(ctx.dbFile, name);
      if (!existsSync(target)) throw codedError('备份文件不存在', 'BACKUP_NOT_FOUND');
      res.setHeader('Cache-Control', 'no-store');
      res.download(target, name, (error) => {
        if (error && !res.headersSent) sendMaintenanceError(res, error);
      });
    } catch (error) {
      sendMaintenanceError(res, error);
    }
  });

  ctx.app.post('/api/maintenance/db/backups/:name/verify', (req, res) => {
    try {
      const name = req.params.name;
      if (!isBackupName(name)) throw codedError('备份文件名无效', 'INVALID_BACKUP_NAME');
      res.json(verifyBackupFile(ctx.dbFile, name));
    } catch (error) {
      sendMaintenanceError(res, error);
    }
  });
}

function registerBackupWriteRoutes(ctx: MaintenanceContext): void {
  ctx.app.post('/api/maintenance/db/backup', async (_req, res) => {
    if (!ctx.beginMutation(res)) return;
    try {
      const result = await ctx.track(createManualBackup(ctx.store, ctx.dbFile));
      auditSecurityAction(ctx.store, { capability: 'maintenance.backup.create', object: result.name });
      res.json(result);
    } catch (error) {
      sendMaintenanceError(res, error);
    } finally {
      ctx.endMutation();
    }
  });

  ctx.app.delete('/api/maintenance/db/backups/:name', (req, res) => {
    if (!ctx.beginMutation(res)) return;
    try {
      const name = req.params.name;
      if (!isBackupName(name)) throw codedError('备份文件名无效', 'INVALID_BACKUP_NAME');
      const result = deleteBackup(ctx.dbFile, name, confirmGiven(req.body, req.query));
      auditSecurityAction(ctx.store, { capability: 'maintenance.backup.delete', object: name });
      res.json(result);
    } catch (error) {
      sendMaintenanceError(res, error);
    } finally {
      ctx.endMutation();
    }
  });
}

function registerRestoreRoutes(ctx: MaintenanceContext): void {
  ctx.app.post('/api/maintenance/db/restore', async (req, res) => {
    if (!ctx.beginMutation(res)) return;
    try {
      if (!confirmGiven(req.body, req.query)) throw codedError('需要确认恢复操作', 'CONFIRM_REQUIRED');
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      if (!isBackupName(name)) throw codedError('备份文件名无效', 'INVALID_BACKUP_NAME');
      if (ctx.activeRuns() > 0) throw codedError('当前有任务运行中，请等待完成后再暂存恢复', 'ACTIVE_RUNS');
      const result = await ctx.track(stageRestore(ctx.store, ctx.dbFile, name));
      auditSecurityAction(ctx.store, {
        capability: 'maintenance.restore.stage',
        object: name,
        reason: `safety=${result.pendingRestore.safetyBackup}`,
      });
      res.json(result);
    } catch (error) {
      sendMaintenanceError(res, error);
    } finally {
      ctx.endMutation();
    }
  });

  ctx.app.post('/api/maintenance/db/restore/cancel', (_req, res) => {
    if (!ctx.beginMutation(res)) return;
    try {
      const result = cancelRestore(ctx.dbFile);
      if (result.canceled) auditSecurityAction(ctx.store, { capability: 'maintenance.restore.cancel', object: 'pending' });
      res.json(result);
    } catch (error) {
      sendMaintenanceError(res, error);
    } finally {
      ctx.endMutation();
    }
  });
}

export function registerMaintenanceRoutes(
  app: Express,
  store: Store,
  dbFile: string,
  lifecycle: ServerLifecycle,
  options: MaintenanceRouteOptions = {},
): void {
  let busy = false;
  const pending = new Set<Promise<void>>();
  // The SQLite backup outlives a disconnected HTTP client.
  lifecycle.defer(async () => {
    await Promise.allSettled(pending);
  });
  const ctx: MaintenanceContext = {
    app,
    store,
    dbFile,
    lifecycle,
    activeRuns: () => options.activeRuns?.() ?? 0,
    beginMutation: (res) => {
      if (lifecycle.isClosing) {
        res.status(503).json({ ok: false, error: 'Server is closing' });
        return false;
      }
      if (busy) {
        res.status(409).json({ error: '已有维护操作进行中，请稍后再试', code: 'MAINTENANCE_BUSY' });
        return false;
      }
      busy = true;
      return true;
    },
    endMutation: () => {
      busy = false;
    },
    track: (promise) => {
      const marker = promise.then(
        () => undefined,
        () => undefined,
      );
      pending.add(marker);
      void marker.finally(() => pending.delete(marker));
      return promise;
    },
  };
  registerStatusRoute(ctx);
  registerBackupReadRoutes(ctx);
  registerBackupWriteRoutes(ctx);
  registerRestoreRoutes(ctx);
}
