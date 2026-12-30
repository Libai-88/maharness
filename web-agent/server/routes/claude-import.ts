/**
 * server/routes/claude-import.ts —— .claude/agents、commands 导入与外部 hooks 显式审批 API
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Express, Request } from 'express';
import { type RouteDeps, requestWorkspace } from './shared';
import { workspaceRealPath } from './workspaces';
import {
  listImportedAgents,
  previewClaudeImport,
  importClaudeAssets,
  approveClaudeHook,
  runApprovedClaudeHook,
} from '../claude-import/service';

function workspaceParam(req: Request): string {
  return String(req.body?.workspace ?? req.query.workspace ?? '').trim();
}

/** 限定工作区必须是已登记 workspace 或会话沙箱目录，防借导入接口扫描任意系统目录。 */
function resolveAllowedWorkspace(req: Request, deps: RouteDeps): string {
  const raw = workspaceParam(req);
  if (!raw) return requestWorkspace(req, deps);
  const abs = workspaceRealPath(resolve(raw));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error('指定工作区目录不存在');
  const knownRoots = [
    ...deps.store.listWorkspaces().map((w) => resolve(workspaceRealPath(w.path))),
    resolve(workspaceRealPath(deps.kernel.config.get<string>('sandboxRoot', deps.kernel.rootDir))),
  ];
  const ok = knownRoots.some((r) => (process.platform === 'win32' ? r.toLowerCase() === abs.toLowerCase() : r === abs));
  if (!ok) throw new Error('该路径未登记为工作区，请先在「工作区」中添加后再导入 .claude 资产');
  return abs;
}

export function registerClaudeImportRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  const dataDir = kernel.paths.data;

  app.get('/api/claude-import/preview', (req, res) => {
    try {
      const workspace = resolveAllowedWorkspace(req, deps);
      res.json({ ok: true, scan: previewClaudeImport(workspace, dataDir), importedAgents: listImportedAgents(dataDir) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/claude-import/import', (req, res) => {
    try {
      const workspace = resolveAllowedWorkspace(req, deps);
      const agentSlugs = Array.isArray(req.body?.agentSlugs) ? req.body.agentSlugs.map(String) : undefined;
      const commandSlugs = Array.isArray(req.body?.commandSlugs) ? req.body.commandSlugs.map(String) : undefined;
      const result = importClaudeAssets({ workspaceDir: workspace, dataDir, store, kernel, agentSlugs, commandSlugs });
      res.json({ ok: true, result, scan: previewClaudeImport(workspace, dataDir) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/claude-import/hooks/approve', (req, res) => {
    try {
      const workspace = resolveAllowedWorkspace(req, deps);
      const out = approveClaudeHook(workspace, dataDir, String(req.body?.hookId ?? ''));
      res
        .status(out.ok ? 200 : 404)
        .json({ ...out, note: '已登记批准；外部命令不会自动后台触发，需显式点击运行，且始终经 L1 沙箱与脱敏环境执行。' });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/claude-import/hooks/run', async (req, res) => {
    try {
      const workspace = resolveAllowedWorkspace(req, deps);
      const out = await runApprovedClaudeHook({ workspaceDir: workspace, dataDir, hookId: String(req.body?.hookId ?? '') });
      res.status(out.ok ? 200 : 400).json(out);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
