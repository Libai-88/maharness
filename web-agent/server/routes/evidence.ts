import type { Express, NextFunction, Request, Response } from 'express';
import type { FrameworkChanges } from '../framework-changes';
import { EvidenceService } from '../evidence/service';
import { evaluateGoal } from '../goals/closure';
import { RunError, type RunService } from '../run-service';
import type { RouteDeps } from './shared';
import { tenantIdOf } from './shared';

type Wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => void;
interface Ctx {
  wrap: Wrap;
  id: (req: Request) => string;
  changes: FrameworkChanges;
}

function acceptanceInput(body: unknown): { scope?: unknown; remainingRisk?: unknown; acceptedBy?: unknown } {
  return (body ?? {}) as { scope?: unknown; remainingRisk?: unknown; acceptedBy?: unknown };
}

function acceptRisk(service: EvidenceService, tenantId: string, subjectKey: string, body: unknown) {
  try {
    return service.acceptRisk(tenantId, subjectKey, acceptanceInput(body));
  } catch (error) {
    throw new RunError(400, 'INVALID_RISK_ACCEPTANCE', error instanceof Error ? error.message : String(error));
  }
}

function registerRunEvidenceRoutes(app: Express, deps: RouteDeps, service: RunService, ctx: Ctx): void {
  const evidence = new EvidenceService(deps.store.evidence, deps.store.runs);
  app.get(
    '/api/v2/runs/:id/evidence',
    ctx.wrap((req, res) => {
      const tenantId = tenantIdOf(req);
      const run = service.get(ctx.id(req), tenantId);
      const pack = evidence.forRun(tenantId, run);
      res.json({ pack, goal: evaluateGoal(deps.store, run, { evidence: pack }) });
    }),
  );
  app.post(
    '/api/v2/runs/:id/evidence/risk-acceptances',
    ctx.wrap((req, res) => {
      const role = (req as Request & { apiRole?: string }).apiRole;
      if (role === 'readonly') throw new RunError(403, 'USER_AUTHORIZATION_REQUIRED', '需要用户写权限');
      const tenantId = tenantIdOf(req);
      const run = service.get(ctx.id(req), tenantId);
      const acceptance = acceptRisk(evidence, tenantId, `run:${run.id}`, req.body);
      const pack = evidence.forRun(tenantId, run);
      res.status(201).json({ acceptance, pack, goal: evaluateGoal(deps.store, run, { evidence: pack }) });
    }),
  );
}

function registerChangeEvidenceRoutes(app: Express, deps: RouteDeps, service: RunService, ctx: Ctx): void {
  const evidence = new EvidenceService(deps.store.evidence, deps.store.runs);
  const requireDeveloper = (req: Request) => {
    const role = (req as Request & { apiRole?: string }).apiRole;
    if ((role && role !== 'admin') || service.workspacePermission(tenantIdOf(req)).profile !== 'developer')
      throw new RunError(403, 'DEVELOPER_AUTHORIZATION_REQUIRED', '需要用户管理员开启工作区开发者权限');
  };
  app.get(
    '/api/v2/framework/changes/:id/evidence',
    ctx.wrap(async (req, res) => {
      requireDeveloper(req);
      const tenantId = tenantIdOf(req);
      res.json({ pack: evidence.forChange(tenantId, await ctx.changes.get(ctx.id(req), tenantId)) });
    }),
  );
  app.post(
    '/api/v2/framework/changes/:id/evidence/risk-acceptances',
    ctx.wrap(async (req, res) => {
      requireDeveloper(req);
      const tenantId = tenantIdOf(req);
      const change = await ctx.changes.get(ctx.id(req), tenantId);
      const acceptance = acceptRisk(evidence, tenantId, `change:${change.id}`, req.body);
      res.status(201).json({ acceptance, pack: evidence.forChange(tenantId, change) });
    }),
  );
}

export function registerEvidenceRoutes(app: Express, deps: RouteDeps, service: RunService, ctx: Ctx): void {
  registerRunEvidenceRoutes(app, deps, service, ctx);
  registerChangeEvidenceRoutes(app, deps, service, ctx);
}
