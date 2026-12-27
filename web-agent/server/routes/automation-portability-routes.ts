import type { Express, Request, Response } from 'express';
import { tenantIdOf } from './shared';
import { sendAutomationError, type AutomationPorts } from './automation-routes-shared';

function requireWrite(req: Request, res: Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
  res.status(403).json({ error: '自动化导入导出写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
  return false;
}

function idsOf(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  const text = Array.isArray(raw) ? raw.join(',') : String(raw);
  const ids = text
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length ? [...new Set(ids)] : undefined;
}

export function registerAutomationPortabilityRoutes(app: Express, ports: AutomationPorts): void {
  app.get('/api/automations/export', (req, res) => {
    try {
      const result = ports.portability.exportAutomations(tenantIdOf(req), idsOf(req.query.ids));
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Automation-Export-Format', result.format);
      res.send(result.content);
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/import/preview', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      res.json(ports.portability.previewAutomationImport(tenantIdOf(req), req.body ?? {}));
    } catch (error) {
      sendAutomationError(res, error);
    }
  });

  app.post('/api/automations/import', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      res.json(ports.portability.importAutomations(tenantIdOf(req), req.body ?? {}));
    } catch (error) {
      sendAutomationError(res, error);
    }
  });
}
