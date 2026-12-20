import type { Express } from 'express';
import { tenantIdOf } from './shared';
import { sendAutomationError, type AutomationPorts } from './automation-routes-shared';

export function registerAutomationDeliveryRoutes(app: Express, ports: AutomationPorts): void {
  app.get('/api/automations/deliveries', (req, res) => {
    try {
      const tenantId = tenantIdOf(req);
      const unreadOnly = req.query.unreadOnly === '1' || req.query.unreadOnly === 'true';
      const limit = Number(req.query.limit ?? 30);
      res.json({ deliveries: ports.delivery.deliveries(tenantId, { unreadOnly, limit: Number.isFinite(limit) ? limit : 30 }) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/deliveries/:receiptId/read', (req, res) => {
    try {
      res.json({ delivery: ports.delivery.markDeliveryRead(tenantIdOf(req), String(req.params.receiptId)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });
}
