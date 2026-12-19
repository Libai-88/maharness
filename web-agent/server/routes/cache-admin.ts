/**
 * server/routes/cache-admin.ts —— 缓存降级记忆观测与手动清除（P1-4）。
 * 实际状态由对话插件持有；本层只做窄端口转发与参数校验。
 */
import type { Express, Response } from 'express';
import type { RouteDeps } from './shared';
import { getCacheAdmin } from '../http/chat-service';
import { UsecaseError } from '../usecases/error';
import { previewModelCacheProfile } from '../usecases/provider-models';

function optionalQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function registerCacheAdminRoutes(app: Express, deps: RouteDeps): void {
  app.post('/api/providers/:id/cache-profile/preview', (req, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      res.json(previewModelCacheProfile({ kernel: deps.kernel, store: deps.store }, req.params.id, req.query, body));
    } catch (error) {
      if (error instanceof UsecaseError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  app.get('/api/cache/hints', (_req, res) => {
    const admin = getCacheAdmin(deps.kernel);
    res.json({ hints: admin?.listHints() ?? [] });
  });

  app.delete('/api/cache/hints', (req, res: Response) => {
    try {
      const admin = getCacheAdmin(deps.kernel);
      if (!admin) throw new UsecaseError(503, '对话引擎未加载，无法清除缓存降级记忆');
      const providerId = optionalQuery(req.query.provider);
      const model = optionalQuery(req.query.model);
      if (Boolean(providerId) !== Boolean(model)) throw new UsecaseError(400, '清除单条记忆需同时提供 provider 与 model');
      const hints = admin.clearHints(providerId, model);
      res.json({ ok: true, hints });
    } catch (error) {
      if (error instanceof UsecaseError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      throw error;
    }
  });
}
