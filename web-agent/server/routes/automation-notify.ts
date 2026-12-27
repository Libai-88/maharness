import type { Express, Request, Response } from 'express';
import { AutomationError } from '../automation-errors';
import { auditSecurityAction } from '../http/audit-actions';
import { AutomationNotifyService } from '../automation-notifications/service';
import type { NotifyDeliveryState } from '../automation-notifications/types';
import { tenantIdOf, type RouteDeps } from './shared';

const services = new WeakMap<object, AutomationNotifyService>();

export function automationNotifyServiceFor(deps: RouteDeps): AutomationNotifyService {
  const key = deps.store as object;
  let svc = services.get(key);
  if (!svc) {
    const alerts = (
      deps.store as unknown as { automations?: { alerts?: ConstructorParameters<typeof AutomationNotifyService>[0]['alerts'] } }
    ).automations?.alerts;
    svc = new AutomationNotifyService({
      rootDir: deps.kernel.rootDir,
      alerts,
      auditStore: deps.store,
      vault: () => deps.cards?.getVault(),
      autoStart: true,
    });
    services.set(key, svc);
  }
  return svc;
}

function requireWrite(req: Request, res: Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
  res.status(403).json({ error: '外部通知与告警路由写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
  return false;
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof AutomationError) {
    res.status(err.status).json({ code: err.code, error: err.message });
    return;
  }
  res.status(500).json({ code: 'INTERNAL_ERROR', error: '操作失败，请稍后重试' });
}

type SvcGetter = () => AutomationNotifyService;

function registerChannelNotifyRoutes(app: Express, deps: RouteDeps, svc: SvcGetter): void {
  app.get('/api/automations/notify/channels', (req, res) => {
    try {
      return res.json({ channels: svc().store.listChannels(tenantIdOf(req)) });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.post('/api/automations/notify/channels', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const channel = svc().store.upsertChannel(tenantIdOf(req), (req.body ?? {}) as Record<string, unknown>, deps.cards?.getVault());
      auditSecurityAction(deps.store, {
        capability: 'automation.notify.channel.upsert',
        object: `notify-channel:${channel.id}`,
        reason: `${channel.kind}:${channel.name}`,
      });
      return res.json({ channel });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.delete('/api/automations/notify/channels/:id', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const removed = svc().store.deleteChannel(tenantIdOf(req), String(req.params.id));
      if (!removed) return res.status(404).json({ code: 'NOTIFY_CHANNEL_NOT_FOUND', error: '通知渠道不存在' });
      auditSecurityAction(deps.store, { capability: 'automation.notify.channel.delete', object: `notify-channel:${req.params.id}` });
      return res.json({ ok: true });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.post('/api/automations/notify/channels/:id/test', async (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      return res.json(await svc().testChannel(tenantIdOf(req), String(req.params.id)));
    } catch (err) {
      return sendError(res, err);
    }
  });
}

function registerPolicySilenceRoutes(app: Express, deps: RouteDeps, svc: SvcGetter): void {
  app.get('/api/automations/notify/policy', (req, res) => {
    try {
      return res.json({ policy: svc().store.getPolicy(tenantIdOf(req)) });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.put('/api/automations/notify/policy', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const policy = svc().store.savePolicy(tenantId, req.body);
      auditSecurityAction(deps.store, {
        capability: 'automation.notify.policy.update',
        object: `tenant:${tenantId}`,
        reason: `enabled=${policy.enabled},routes=${policy.routes.length}`,
      });
      return res.json({ policy });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.get('/api/automations/notify/silences', (req, res) => {
    try {
      return res.json({ silences: svc().store.listSilences(tenantIdOf(req)) });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.post('/api/automations/notify/silences', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const silence = svc().store.addSilence(tenantIdOf(req), (req.body ?? {}) as Record<string, unknown>);
      auditSecurityAction(deps.store, {
        capability: 'automation.notify.silence.add',
        object: `notify-silence:${silence.id}`,
        reason: silence.comment,
      });
      return res.status(201).json({ silence });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.delete('/api/automations/notify/silences/:id', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      if (!svc().store.deleteSilence(tenantIdOf(req), String(req.params.id))) {
        return res.status(404).json({ code: 'SILENCE_NOT_FOUND', error: '静默规则不存在' });
      }
      auditSecurityAction(deps.store, { capability: 'automation.notify.silence.delete', object: `notify-silence:${req.params.id}` });
      return res.json({ ok: true });
    } catch (err) {
      return sendError(res, err);
    }
  });
}

function registerDeliveryNotifyRoutes(app: Express, svc: SvcGetter): void {
  app.get('/api/automations/notify/deliveries', (req, res) => {
    try {
      const rawState =
        typeof req.query.state === 'string' && req.query.state !== 'all' ? (req.query.state as NotifyDeliveryState) : undefined;
      const limit = Number(req.query.limit ?? 80);
      return res.json({ deliveries: svc().store.listDeliveries(tenantIdOf(req), rawState, Number.isFinite(limit) ? limit : 80) });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.post('/api/automations/notify/deliveries/:id/retry', async (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      return res.json({ delivery: await svc().retryDelivery(tenantIdOf(req), String(req.params.id)) });
    } catch (err) {
      return sendError(res, err);
    }
  });
  app.post('/api/automations/notify/flush', async (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const now = typeof req.body?.now === 'number' && Number.isFinite(req.body.now) ? req.body.now : undefined;
      await svc().flush(now);
      return res.json({ ok: true });
    } catch (err) {
      return sendError(res, err);
    }
  });
}

export function registerAutomationNotifyRoutes(app: Express, deps: RouteDeps): void {
  const getSvc: SvcGetter = () => automationNotifyServiceFor(deps);
  registerChannelNotifyRoutes(app, deps, getSvc);
  registerPolicySilenceRoutes(app, deps, getSvc);
  registerDeliveryNotifyRoutes(app, getSvc);
}
