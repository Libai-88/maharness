import type { Express, Request, Response } from 'express';
import { tenantIdOf } from './shared';
import type { MemoryAdminService } from '../host/adapters/memory';

export interface MemoryPortabilityContext {
  service: MemoryAdminService | undefined;
  requireService: (res: Response) => boolean;
  requireWrite: (req: Request, res: Response) => boolean;
  fail: (res: Response, error: unknown) => unknown;
}

function bodyOf(req: Request): Record<string, unknown> {
  const body = req.body;
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function bundleOf(body: Record<string, unknown>): unknown {
  return body.bundle !== undefined ? body.bundle : body;
}

function optionsOf(body: Record<string, unknown>): { strategy?: unknown; resolutions?: unknown } {
  return { strategy: body.strategy, resolutions: body.resolutions };
}

function registerExportRoute(app: Express, ctx: MemoryPortabilityContext): void {
  app.get('/api/memory/export', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const result = ctx.service.exportMemory(tenantIdOf(req), req.query.format ?? 'json');
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Memory-Export-Format', result.format);
      res.send(result.content);
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

function registerImportRoutes(app: Express, ctx: MemoryPortabilityContext): void {
  app.post('/api/memory/import/preview', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const body = bodyOf(req);
      res.json(ctx.service.previewImport(tenantIdOf(req), bundleOf(body), optionsOf(body)));
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.post('/api/memory/import', async (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const body = bodyOf(req);
      res.json(await ctx.service.importMemory(tenantIdOf(req), bundleOf(body), optionsOf(body)));
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

function registerConflictRoutes(app: Express, ctx: MemoryPortabilityContext): void {
  app.get('/api/memory/conflicts', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      res.json(ctx.service.listConflicts(tenantIdOf(req)));
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.post('/api/memory/conflicts/resolve', async (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      res.json(await ctx.service.resolveConflict(tenantIdOf(req), bodyOf(req)));
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

export function registerMemoryPortabilityRoutes(app: Express, ctx: MemoryPortabilityContext): void {
  registerExportRoute(app, ctx);
  registerImportRoutes(app, ctx);
  registerConflictRoutes(app, ctx);
}
