import type { Express, Request, Response } from 'express';
import { registerMemoryPortabilityRoutes } from './memory-portability-routes';
import { registerMemoryGovernanceRoutes } from './memory-governance-routes';
import { tenantIdOf, type RouteDeps } from './shared';
import {
  MemoryRuntimeError,
  type EmbeddingVaultAccess,
  type MemoryAdminService,
  type MemoryCleanupMode,
  type MemoryFactCreateInput,
  type MemoryFactFilter,
  type MemoryFactPatch,
  type MemoryListQuery,
} from '../host/adapters/memory';
import { VaultUnavailableError } from '../cards/secret-vault';

export interface MemoryRouteContext {
  service: MemoryAdminService | undefined;
  requireService: (res: Response) => boolean;
  requireWrite: (req: Request, res: Response) => boolean;
  fail: (res: Response, error: unknown) => unknown;
}

function listQueryOf(raw: Request['query']): MemoryListQuery {
  const query: MemoryListQuery = {};
  if (typeof raw.q === 'string' && raw.q.trim()) query.q = raw.q;
  if (typeof raw.filter === 'string' && raw.filter) query.filter = raw.filter as MemoryFactFilter;
  if (typeof raw.limit === 'string' && raw.limit) query.limit = Number(raw.limit);
  if (typeof raw.offset === 'string' && raw.offset) query.offset = Number(raw.offset);
  return query;
}

function bodyOf(req: Request): Record<string, unknown> {
  const body = req.body;
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function registerFactReadRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.get('/api/memory', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      res.json(ctx.service.list(tenantIdOf(req), listQueryOf(req.query)));
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.post('/api/memory/facts', async (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const fact = await ctx.service.create(tenantId, bodyOf(req) as unknown as MemoryFactCreateInput);
      res.status(201).json({ fact, stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.patch('/api/memory/facts/:id', async (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const fact = await ctx.service.update(tenantId, String(req.params.id), bodyOf(req) as unknown as MemoryFactPatch);
      res.json({ fact, stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

function registerFactStateRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.post('/api/memory/facts/:id/revoke', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      res.json({ fact: ctx.service.revoke(tenantId, String(req.params.id)), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.post('/api/memory/facts/:id/restore', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      res.json({ fact: ctx.service.restore(tenantId, String(req.params.id)), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.delete('/api/memory/facts/:id', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const result = ctx.service.remove(tenantId, String(req.params.id));
      res.json({ ...result, stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.post('/api/memory/cleanup', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const mode = typeof bodyOf(req).mode === 'string' ? (bodyOf(req).mode as MemoryCleanupMode['mode']) : undefined;
      res.json({ ...ctx.service.cleanup(tenantId, { mode }), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

function registerBlockRoutes(app: Express, ctx: MemoryRouteContext): void {
  app.get('/api/memory/blocks', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const tenantId = tenantIdOf(req);
      res.json({ blocks: ctx.service.listBlocks(tenantId), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.put('/api/memory/blocks/:name', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const block = ctx.service.setBlock(tenantId, req.params.name, bodyOf(req).content);
      res.json({ block, blocks: ctx.service.listBlocks(tenantId), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });

  app.delete('/api/memory/blocks/:name', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const result = ctx.service.deleteBlock(tenantId, req.params.name);
      res.json({ ...result, blocks: ctx.service.listBlocks(tenantId), stats: ctx.service.stats(tenantId) });
    } catch (error) {
      ctx.fail(res, error);
    }
  });
}

function vaultAdapter(deps: RouteDeps): EmbeddingVaultAccess | undefined {
  const vault = deps.cards?.getVault();
  if (!vault) return undefined;
  const guard = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof VaultUnavailableError) {
        throw new MemoryRuntimeError(503, 'MEMORY_SECRET_VAULT_UNAVAILABLE', '本机加密保管库尚未就绪，请先在设置中启用主密钥');
      }
      throw error;
    }
  };
  return {
    get: (tenantId, ref) => guard(() => vault.get(tenantId, ref)),
    has: (tenantId, ref) => guard(() => vault.has(tenantId, ref)),
    set: (tenantId, ref, value) => guard(() => vault.set(tenantId, ref, value)),
    remove: (tenantId, ref) => guard(() => vault.remove(tenantId, ref)),
  };
}

export function registerMemoryRoutes(app: Express, deps: RouteDeps): void {
  const service = deps.memory;
  if (service) service.governance.setEmbeddingVault(vaultAdapter(deps));
  const ctx: MemoryRouteContext = {
    service,
    requireService: (res) => {
      if (service) return true;
      res.status(503).json({ error: '长期记忆服务尚未就绪', code: 'MEMORY_UNAVAILABLE' });
      return false;
    },
    requireWrite: (req, res) => {
      if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
      res.status(403).json({ error: '长期记忆写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
      return false;
    },
    fail: (res, error) => {
      if (error instanceof MemoryRuntimeError) return res.status(error.status).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: '长期记忆服务内部错误', code: 'MEMORY_INTERNAL' });
    },
  };
  registerFactReadRoutes(app, ctx);
  registerFactStateRoutes(app, ctx);
  registerBlockRoutes(app, ctx);
  registerMemoryPortabilityRoutes(app, ctx);
  registerMemoryGovernanceRoutes(app, ctx);
}
