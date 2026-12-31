/**
 * server/routes/providers.ts —— Provider 管理（协议适配层，ADR 0010）
 *
 * 这里只解析请求、调用例、映射状态码；校验、SSRF 边界、并发版本与健康联动都在
 * `server/usecases/providers.ts`。路由文件的体积因此与"端点数"成正比，而不是与业务复杂度成正比。
 */
import type { Express, Response } from 'express';
import type { RouteDeps } from './shared';
import { auditSecurityAction } from '../http/audit-actions';
import { UsecaseError } from '../usecases/error';
import {
  checkToolCall,
  createProvider,
  listChatModels,
  listProviders,
  providerDiagnostics,
  providerGateway,
  removeProvider,
  testProvider,
  updateProvider,
} from '../usecases/providers';
import { pullModels, readModels, updateModelProfile } from '../usecases/provider-models';
import { buildProviderDiagnostics, buildProviderGatewaySnapshot } from '../usecases/provider-support';
import type { ProviderDiagnosticModel, ProviderDiagnostics } from '../usecases/provider-support';

export type { ProviderDiagnosticModel, ProviderDiagnostics };
export { buildProviderDiagnostics, buildProviderGatewaySnapshot };

/** 用例错误 → HTTP 响应；其它异常交给 express 的兜底处理（与原实现一致）。 */
function fail(res: Response, error: unknown): Response | undefined {
  if (error instanceof UsecaseError) return res.status(error.status).json({ error: error.message });
  return undefined;
}

type ProviderRouteCtx = Parameters<typeof listProviders>[0];

async function createProviderAudited(ctx: ProviderRouteCtx, store: RouteDeps['store'], body: Record<string, unknown>) {
  const out = await createProvider(ctx, body);
  auditSecurityAction(store, { capability: 'provider.create', object: `provider:${out.id}`, reason: 'created' });
  return out;
}

async function updateProviderAudited(ctx: ProviderRouteCtx, store: RouteDeps['store'], id: string, input: Record<string, unknown>) {
  const rotated = typeof input.apiKey === 'string' && input.apiKey.trim().length > 0;
  const out = await updateProvider(ctx, id, input);
  auditSecurityAction(store, {
    capability: rotated ? 'provider.key.rotate' : 'provider.update',
    object: `provider:${id}`,
    reason: rotated ? 'api-key-updated' : 'updated',
  });
  return out;
}

async function removeProviderAudited(ctx: ProviderRouteCtx, store: RouteDeps['store'], id: string, body: Record<string, unknown>) {
  const out = await removeProvider(ctx, id, body);
  auditSecurityAction(store, { capability: 'provider.delete', object: `provider:${id}`, reason: 'deleted' });
  return out;
}

type RouteInput = { params: Record<string, string>; body: unknown; query: Record<string, unknown> };

function wrapProviderRoute(handler: (req: RouteInput) => unknown) {
  return async (req: { params?: Record<string, string>; body?: unknown; query?: Record<string, unknown> }, res: Response) => {
    try {
      const out = await handler({
        params: req.params ?? {},
        body: req.body ?? {},
        query: req.query ?? {},
      });
      if (!res.headersSent) res.json(out);
    } catch (error) {
      if (!fail(res, error)) throw error;
    }
  };
}

function registerModelRoutes(app: Express, ctx: ProviderRouteCtx, route: typeof wrapProviderRoute): void {
  app.post(
    '/api/providers/models',
    route(({ body }) => pullModels(ctx, body as Record<string, unknown>)),
  );
  app.get(
    '/api/providers/:id/models',
    route(({ params }) => readModels(ctx.store, params.id)),
  );
  app.patch(
    '/api/providers/:id/models',
    route(({ params, query, body }) => updateModelProfile(ctx, params.id, query, body as Record<string, unknown>)),
  );
  app.get(
    '/api/models',
    route(() => listChatModels(ctx)),
  );
}

export function registerProviderRoutes(app: Express, deps: RouteDeps): void {
  const ctx = { kernel: deps.kernel, store: deps.store, modelScope: deps.modelScope };
  const route = wrapProviderRoute;

  app.post('/api/providers/:id/tool-check', async (req, res) => {
    try {
      res.json(await checkToolCall(ctx, req.params.id, (req.body ?? {}) as Record<string, unknown>));
    } catch (error) {
      // Transport failure cannot establish or revoke model capability.
      if (error instanceof UsecaseError && error.status === 502) return res.status(502).json({ error: error.message, status: 'unknown' });
      if (!fail(res, error)) throw error;
    }
  });

  app.get(
    '/api/providers/gateway',
    route(() => providerGateway(ctx)),
  );
  app.get(
    '/api/providers',
    route(() => listProviders(ctx)),
  );
  app.get(
    '/api/providers/:id/diagnose',
    route(({ params }) => providerDiagnostics(ctx, params.id)),
  );
  app.post(
    '/api/providers',
    route(({ body }) => createProviderAudited(ctx, deps.store, body as Record<string, unknown>)),
  );
  app.patch(
    '/api/providers/:id',
    route(({ params, body }) => updateProviderAudited(ctx, deps.store, params.id, body as Record<string, unknown>)),
  );
  app.delete(
    '/api/providers/:id',
    route(({ params, body }) => removeProviderAudited(ctx, deps.store, params.id, body as Record<string, unknown>)),
  );

  /** 连接测试：HTTP 语义与原来一致——失败也是 400，body 带 ok:false。 */
  app.post('/api/providers/test', async (req, res) => {
    try {
      const out = await testProvider(ctx, (req.body ?? {}) as Record<string, unknown>);
      res.status(out.ok ? 200 : 400).json(out);
    } catch (error) {
      if (!fail(res, error)) throw error;
    }
  });

  registerModelRoutes(app, ctx, route);
}
