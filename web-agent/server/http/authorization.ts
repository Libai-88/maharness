import type { Express, RequestHandler } from 'express';
import { registerSandboxRoutes } from '../routes/sandbox';

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export const requireAdmin: RequestHandler = (req, res, next) => {
  const role = (req as typeof req & { apiRole?: string }).apiRole;
  if (!role || role === 'admin') return next();
  res.status(403).json({ error: 'Forbidden: 需要 admin token' });
};

/** Express 同时匹配授权挂载点与业务路由，保持大小写和路径分段语义一致。 */
export function registerApiAuthorization(app: Express): void {
  app.use(
    [
      '/api/tenants',
      '/api/tokens',
      '/api/maintenance',
      '/api/cache/hints',
      '/api/security/audit',
      '/api/security/center',
      '/api/security/secrets',
      '/api/mcp',
      '/api/tool-ops',
      '/api/observability',
      '/api/sandbox',
    ],
    requireAdmin,
  );
  app.use(
    ['/api/providers', '/api/config', '/api/plugins', '/api/skills', '/api/workspaces', '/api/personas', '/api/rules', '/api/evolve'],
    (req, res, next) => {
      if (MUTATING_METHODS.has(req.method)) return requireAdmin(req, res, next);
      next();
    },
  );
  registerSandboxRoutes(app);
}
