import type { Express } from 'express';
import { dirname, join } from 'node:path';
import { Store } from '../db';
import type { ServerLifecycle } from '../lifecycle';

export function registerMaintenanceRoutes(app: Express, store: Store, dbFile: string, lifecycle: ServerLifecycle): void {
  app.get('/api/maintenance/db', (_req, res) => {
    const issues = store.integrityCheck();
    res.json({
      schemaVersion: store.schemaVersion,
      integrityOk: issues.length === 0,
      issues,
      backups: Store.listBackups(dbFile),
    });
  });

  const backups = new Set<Promise<void>>();
  // The SQLite backup outlives a disconnected HTTP client.
  lifecycle.defer(async () => {
    await Promise.allSettled(backups);
  });

  app.post('/api/maintenance/db/backup', async (_req, res) => {
    if (lifecycle.isClosing) return res.status(503).json({ ok: false, error: 'Server is closing' });
    store.vacuum();
    const name = `agent-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.db`;
    const target = join(dirname(dbFile), 'backups', name);
    let backup: Promise<void> | undefined;
    try {
      backup = store.backupTo(target);
      backups.add(backup);
      await backup;
      res.json({ ok: true, name });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (backup) backups.delete(backup);
    }
  });
}
