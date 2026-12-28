import type { Express, Request, Response } from 'express';
import { tenantIdOf } from './shared';
import type { MemoryRouteContext } from './memory';
import type { MemoryAdminService } from '../host/adapters/memory';

function bodyOf(req: Request): Record<string, unknown> {
  const body = req.body;
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function serviceFor(ctx: MemoryRouteContext, req: Request, res: Response, write: boolean): MemoryAdminService | undefined {
  if (!ctx.requireService(res) || !ctx.service) return undefined;
  if (write && !ctx.requireWrite(req, res)) return undefined;
  return ctx.service;
}

function queryRecord(req: Request): Record<string, unknown> {
  return req.query && typeof req.query === 'object' ? (req.query as Record<string, unknown>) : {};
}

async function respond(res: Response, ctx: MemoryRouteContext, run: () => unknown | Promise<unknown>): Promise<void> {
  try {
    res.json(await run());
  } catch (error) {
    ctx.fail(res, error);
  }
}

function registerCandidateReadRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.get('/api/memory/governance', (req, res) => {
    const service = serviceFor(ctx, req, res, false);
    if (!service) return;
    return respond(res, ctx, () => service.governance.overview(tenantIdOf(req)));
  });

  app.get('/api/memory/candidates', (req, res) => {
    const service = serviceFor(ctx, req, res, false);
    if (!service) return;
    return respond(res, ctx, () => service.governance.listCandidates(tenantIdOf(req), queryRecord(req)));
  });

  app.get('/api/memory/forget-queue', (req, res) => {
    const service = serviceFor(ctx, req, res, false);
    if (!service) return;
    return respond(res, ctx, () => service.governance.listForgetQueue(tenantIdOf(req)));
  });

  app.get('/api/memory/embedding', (req, res) => {
    const service = serviceFor(ctx, req, res, false);
    if (!service) return;
    return respond(res, ctx, () => service.governance.getEmbedding(tenantIdOf(req)));
  });
}

function registerCandidateActionRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.post('/api/memory/extract', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.extract(tenantIdOf(req), bodyOf(req)));
  });

  app.post('/api/memory/candidates/analyze', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.analyze(tenantIdOf(req)));
  });

  app.post('/api/memory/extract/benchmark', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.runBenchmark(tenantIdOf(req), bodyOf(req)));
  });

  app.post('/api/memory/candidates/:id/promote', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.promote(tenantIdOf(req), String(req.params.id), bodyOf(req)));
  });

  app.post('/api/memory/candidates/:id/reject', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    const tenantId = tenantIdOf(req);
    return respond(res, ctx, () => {
      const candidate = service.governance.reject(tenantId, String(req.params.id), bodyOf(req).reason);
      return { candidate, stats: service.governance.listCandidates(tenantId, {}).stats };
    });
  });
}

function registerForgetActionRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.post('/api/memory/forget-queue/scan', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.scanForgetQueue(tenantIdOf(req), bodyOf(req)));
  });

  app.post('/api/memory/forget-queue/:id/keep', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    const tenantId = tenantIdOf(req);
    return respond(res, ctx, () => ({
      item: service.governance.keepForgetItem(tenantId, String(req.params.id), bodyOf(req)),
      queue: service.governance.listForgetQueue(tenantId),
    }));
  });

  app.post('/api/memory/forget-queue/:id/forget', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    const tenantId = tenantIdOf(req);
    return respond(res, ctx, () => {
      const result = service.governance.forgetItem(tenantId, String(req.params.id));
      return { ...result, queue: service.governance.listForgetQueue(tenantId), stats: service.stats(tenantId) };
    });
  });
}

function registerEmbeddingAndPolicyRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.patch('/api/memory/embedding', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.updateEmbedding(tenantIdOf(req), bodyOf(req)));
  });

  app.post('/api/memory/embedding/test', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => service.governance.testEmbedding(bodyOf(req), tenantIdOf(req)));
  });

  app.patch('/api/memory/governance/policy', (req, res) => {
    const service = serviceFor(ctx, req, res, true);
    if (!service) return;
    return respond(res, ctx, () => ({ policy: service.governance.updatePolicy(tenantIdOf(req), bodyOf(req)) }));
  });
}

export function registerMemoryGovernanceRoutes(app: Express, ctx: MemoryRouteContext): void {
  registerCandidateReadRoutes(app, ctx);
  registerCandidateActionRoutes(app, ctx);
  registerForgetActionRoutes(app, ctx);
  registerEmbeddingAndPolicyRoutes(app, ctx);
}
