import type { Express, Request, Response } from 'express';
import { tenantIdOf } from './shared';
import { sendAutomationError, type AutomationPorts } from './automation-routes-shared';

function requireWrite(req: Request, res: Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
  res.status(403).json({ error: '自动化告警写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
  return false;
}

function scopeOf(raw: unknown): 'all' | 'active' | 'resolved' {
  if (raw === undefined || raw === 'all') return 'all';
  if (raw === 'active' || raw === 'resolved') return raw;
  return 'all';
}

export function registerAutomationAlertRoutes(app: Express, ports: AutomationPorts): void {
  app.get('/api/automations/alerts', (req, res) => {
    try {
      const raw = req.query.status;
      if (raw !== undefined && raw !== 'all' && raw !== 'active' && raw !== 'resolved') {
        return res.status(400).json({ code: 'INVALID_ALERT_STATUS', error: '告警筛选仅支持 all、active 或 resolved' });
      }
      const limit = Number(req.query.limit ?? 100);
      res.json(ports.alerts.listAlerts(tenantIdOf(req), scopeOf(raw), Number.isFinite(limit) ? limit : 100));
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.get('/api/automations/alerts/policy', (req, res) => {
    try {
      res.json({ policy: ports.alerts.alertPolicy(tenantIdOf(req)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.put('/api/automations/alerts/policy', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      res.json({ policy: ports.alerts.updateAlertPolicy(tenantIdOf(req), req.body ?? {}) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/alerts/:id/ack', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      res.json({ alert: ports.alerts.ackAlert(tenantIdOf(req), String(req.params.id)) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/alerts/:id/resolve', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      res.json({ alert: ports.alerts.resolveAlert(tenantIdOf(req), String(req.params.id), req.body?.note) });
    } catch (error) {
      sendAutomationError(res, error);
    }
  });
}
