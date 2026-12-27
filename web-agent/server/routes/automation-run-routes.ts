import type { Express } from 'express';
import { tenantIdOf } from './shared';
import { automationRevision, sendAutomationError, type AutomationPorts } from './automation-routes-shared';

export function registerAutomationRunRoutes(app: Express, ports: AutomationPorts): void {
  app.get('/api/automations/:id/runs', (req, res) => {
    try {
      const tenantId = tenantIdOf(req);
      ports.read.get(tenantId, String(req.params.id));
      res.json({ occurrences: ports.read.occurrences(tenantId, String(req.params.id)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/run', (req, res) => {
    try {
      const occurrence = ports.run.runNow(
        tenantIdOf(req),
        String(req.params.id),
        req.body?.revision === undefined ? undefined : automationRevision(req.body),
        req.get('idempotency-key'),
      );
      res.status(202).json({ occurrence });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/runs/:runId/cancel', (req, res) => {
    try {
      res.status(202).json(ports.run.cancelRun(tenantIdOf(req), String(req.params.id), String(req.params.runId)));
    } catch (error) {
      sendAutomationError(res, error);
    }
  });
}
