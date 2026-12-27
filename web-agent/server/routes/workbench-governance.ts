import type { Express, Request, Response } from 'express';
import { isItemError, type PersonalItems } from '../host/adapters/items';
import { auditSecurityAction } from '../http/audit-actions';
import { archiveProjectCascade, batchEditDependencies } from '../workbench-governance';
import { WorkbenchTemplateStore, applyTemplate, computeDueReminders } from '../workbench-templates';
import { tenantIdOf, type RouteDeps } from './shared';

const stores = new WeakMap<object, WorkbenchTemplateStore>();

function storeFor(deps: RouteDeps): WorkbenchTemplateStore {
  const key = deps.kernel as object;
  let s = stores.get(key);
  if (!s) {
    s = new WorkbenchTemplateStore(deps.kernel.rootDir);
    stores.set(key, s);
  }
  return s;
}

function requireWrite(req: Request, res: Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
  res.status(403).json({ error: '工作台批量与模板写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
  return false;
}

function itemsService(deps: RouteDeps): PersonalItems {
  const svc = deps.kernel.plugins.resolveService('service:personal-items') as PersonalItems | undefined;
  if (!svc) throw Object.assign(new Error('待办插件未启用'), { status: 503, code: 'ITEMS_UNAVAILABLE' });
  return svc;
}

function wrap(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch((err: unknown) => sendCaught(res, err));
  };
}

function sendCaught(res: Response, err: unknown): void {
  if (isItemError(err)) {
    res.status(err.status).json({ code: err.code, error: err.message });
    return;
  }
  const e = err as { status?: number; code?: string; message?: string };
  if (e?.status && e.status >= 400 && e.status < 600) {
    res.status(e.status).json({ code: e.code ?? 'WORKBENCH_GOVERNANCE_ERROR', error: e.message ?? '请求无效' });
    return;
  }
  res.status(500).json({ code: 'INTERNAL_ERROR', error: '操作失败，请稍后重试' });
}

function registerReminderArchiveRoutes(app: Express, deps: RouteDeps): void {
  app.get(
    '/api/workbench/reminders',
    wrap((req, res) => {
      const timeZone = typeof req.query.timeZone === 'string' && req.query.timeZone ? req.query.timeZone : 'UTC';
      const svc = itemsService(deps);
      const store = storeFor(deps);
      const now = Date.now();
      return res.json(computeDueReminders(svc.list(tenantIdOf(req)), now, timeZone, store.snoozeMap(tenantIdOf(req), now)));
    }),
  );
  app.post(
    '/api/workbench/reminders/snooze',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      const tenantId = tenantIdOf(req);
      const result = storeFor(deps).snooze(
        tenantId,
        String(req.body?.itemId ?? ''),
        Number(req.body?.minutes),
        itemsService(deps).list(tenantId),
      );
      auditSecurityAction(deps.store, {
        capability: 'workbench.reminder.snooze',
        object: `workbench-item:${result.itemId}`,
        reason: `minutes=${req.body?.minutes}`,
      });
      return res.json(result);
    }),
  );
  app.post(
    '/api/items/projects/:id/archive',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      const tenantId = tenantIdOf(req);
      const projectId = String(req.params.id);
      const result = archiveProjectCascade(itemsService(deps), tenantId, projectId, (req.body ?? {}) as Record<string, unknown>);
      auditSecurityAction(deps.store, {
        capability: 'workbench.project.archive',
        object: `workbench-project:${projectId}`,
        reason: `archivedItems=${result.archivedCount}`,
      });
      return res.json(result);
    }),
  );
  app.post(
    '/api/items/batch',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      const result = batchEditDependencies(itemsService(deps), tenantIdOf(req), req.body?.updates);
      auditSecurityAction(deps.store, {
        capability: 'workbench.items.batch',
        object: `tenant:${tenantIdOf(req)}`,
        reason: `updated=${result.count}`,
      });
      return res.json(result);
    }),
  );
}

function registerTemplateRoutes(app: Express, deps: RouteDeps): void {
  app.get(
    '/api/workbench/templates',
    wrap((req, res) => res.json({ templates: storeFor(deps).listTemplates(tenantIdOf(req)) })),
  );
  app.post(
    '/api/workbench/templates',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      return res.status(201).json({ template: storeFor(deps).saveTemplate(tenantIdOf(req), (req.body ?? {}) as Record<string, unknown>) });
    }),
  );
  app.post(
    '/api/workbench/templates/from-items',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      const timeZone = typeof req.body?.timeZone === 'string' && req.body.timeZone ? req.body.timeZone : 'UTC';
      const tpl = storeFor(deps).createTemplateFromItems(
        tenantIdOf(req),
        req.body?.name,
        req.body?.itemIds,
        itemsService(deps).list(tenantIdOf(req)),
        timeZone,
      );
      return res.status(201).json({ template: tpl });
    }),
  );
  app.delete(
    '/api/workbench/templates/:id',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      if (!storeFor(deps).deleteTemplate(tenantIdOf(req), String(req.params.id))) {
        return res.status(404).json({ code: 'TEMPLATE_NOT_FOUND', error: '任务模板不存在' });
      }
      return res.json({ ok: true });
    }),
  );
  app.post(
    '/api/workbench/templates/:id/apply',
    wrap((req, res) => {
      if (!requireWrite(req, res)) return;
      const templateId = String(req.params.id);
      const result = applyTemplate(
        itemsService(deps),
        storeFor(deps),
        tenantIdOf(req),
        templateId,
        (req.body ?? {}) as Record<string, unknown>,
      );
      auditSecurityAction(deps.store, {
        capability: 'workbench.template.apply',
        object: `workbench-template:${templateId}`,
        reason: `created=${result.items.length}`,
      });
      return res.json(result);
    }),
  );
}

export function registerWorkbenchGovernanceRoutes(app: Express, deps: RouteDeps): void {
  registerReminderArchiveRoutes(app, deps);
  registerTemplateRoutes(app, deps);
}
