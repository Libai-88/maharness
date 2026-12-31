import type { Express } from 'express';
import { tenantIdOf, type RouteDeps } from './shared';
import { registerAutomationAlertRoutes } from './automation-alert-routes';
import { registerAutomationDeliveryRoutes } from './automation-delivery-routes';
import { registerAutomationPortabilityRoutes } from './automation-portability-routes';
import { registerAutomationRunRoutes } from './automation-run-routes';
import { automationPorts, automationRevision, sendAutomationError } from './automation-routes-shared';

type AutomationPorts = NonNullable<ReturnType<typeof automationPorts>>;

function registerAutomationItemRoutes(app: Express, ports: AutomationPorts): void {
  app.get('/api/automations/:id', (req, res) => {
    try {
      const tenantId = tenantIdOf(req);
      res.json({
        automation: ports.read.get(tenantId, String(req.params.id)),
        occurrences: ports.read.occurrences(tenantId, String(req.params.id)),
      });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.patch('/api/automations/:id', (req, res) => {
    try {
      const item = ports.write.update(tenantIdOf(req), String(req.params.id), automationRevision(req.body), req.body?.patch ?? {}, 'user');
      res.json({ automation: item });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/confirm', (req, res) => {
    try {
      res.json({ automation: ports.write.confirm(tenantIdOf(req), String(req.params.id), automationRevision(req.body)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/pause', (req, res) => {
    try {
      res.json({ automation: ports.write.pause(tenantIdOf(req), String(req.params.id), automationRevision(req.body)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/:id/resume', (req, res) => {
    try {
      res.json({ automation: ports.write.resume(tenantIdOf(req), String(req.params.id), automationRevision(req.body)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.delete('/api/automations/:id', (req, res) => {
    try {
      const body = { ...(req.body ?? {}), revision: req.body?.revision ?? req.query.revision };
      res.json({ automation: ports.write.cancel(tenantIdOf(req), String(req.params.id), automationRevision(body)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });
}

export function registerAutomationRoutes(app: Express, deps: RouteDeps): void {
  const ports = automationPorts(deps.automations);
  if (!ports) return;

  app.get('/api/automations', (req, res) => {
    const tenantId = tenantIdOf(req);
    res.json({
      automations: ports.read.list(tenantId),
      occurrences: ports.read.occurrences(tenantId),
      deliveries: ports.delivery.deliveries(tenantId, { unreadOnly: true, limit: 20 }),
    });
  });

  app.post('/api/automations', (req, res) => {
    try {
      const item = ports.write.create(tenantIdOf(req), req.body ?? {}, 'user', undefined, req.get('idempotency-key'));
      res.status(201).json({ automation: item });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  registerAutomationAlertRoutes(app, ports);
  registerAutomationPortabilityRoutes(app, ports);
  registerAutomationDeliveryRoutes(app, ports);

  registerAutomationItemRoutes(app, ports);
  registerAutomationRunRoutes(app, ports);
}
