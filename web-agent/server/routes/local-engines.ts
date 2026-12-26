// server/routes/local-engines.ts —— 本地外部引擎配置、状态与探测端点（仅 127.0.0.1 单机）。
import type { Express } from 'express';
import { listLocalEngines, probeLocalEngine, saveLocalEngines } from '../usecases/local-engines';
import type { RouteDeps } from './shared';

export function registerLocalEngineRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  app.get('/api/local-engines', (_req, res) => {
    res.json(listLocalEngines(kernel));
  });
  app.put('/api/local-engines', (req, res) => {
    const result = saveLocalEngines(kernel, req.body);
    res.status(result.status).json(result.body);
  });
  app.post('/api/local-engines/probe', async (req, res) => {
    const result = await probeLocalEngine(kernel, req.body);
    res.status(result.status).json(result.body);
  });
}
