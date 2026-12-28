// server/routes/lsp-servers.ts —— LSP 服务器配置管理（列出 / 保存 / 删除 / 预设 / 真实握手测试）。
import type { Express } from 'express';
import { deleteLspServer, listLspPresets, listLspServers, saveLspServers, testLspServer } from '../usecases/lsp-servers';
import type { RouteDeps } from './shared';

export function registerLspServerRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  app.get('/api/lsp/servers', (_req, res) => {
    res.json(listLspServers(kernel));
  });
  app.put('/api/lsp/servers', (req, res) => {
    const result = saveLspServers(kernel, req.body);
    res.status(result.status).json(result.body);
  });
  app.delete('/api/lsp/servers/:name', (req, res) => {
    const revision = typeof req.query.revision === 'string' && req.query.revision ? req.query.revision : undefined;
    const result = deleteLspServer(kernel, req.params.name ?? '', revision);
    res.status(result.status).json(result.body);
  });
  app.get('/api/lsp/presets', (_req, res) => {
    res.json(listLspPresets(kernel));
  });
  app.post('/api/lsp/servers/test', async (req, res) => {
    const result = await testLspServer(kernel, req.body);
    res.status(result.status).json(result.body);
  });
}
