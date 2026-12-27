// server/routes/session-lineage.ts —— 会话分支谱系树与同位消息版本切换查询（本机单租户隔离）。
import type { Express } from 'express';
import { buildLineageSnapshot, buildLineageTree, collectBranchVersions } from '../session-lineage';
import { tenantIdOf, type RouteDeps } from './shared';

export function registerSessionLineageRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/sessions/:id/lineage', (req, res) => {
    const tenantId = tenantIdOf(req);
    const current = deps.store.getSession(req.params.id, tenantId);
    if (!current) return void res.status(404).json({ error: '会话不存在' });
    const sessions = deps.store
      .listSessions(tenantId)
      .filter((s) => s.id === current.id || s.parentSessionId || s.branchRootId || s.id === current.parentSessionId);
    const snapshot = buildLineageSnapshot(
      sessions.some((s) => s.id === current.id) ? sessions : [...sessions, current],
      current,
      (sessionId) => deps.store.listMessages(sessionId),
    );
    res.json({
      rootId: snapshot.rootId,
      currentId: current.id,
      tree: buildLineageTree(snapshot, current.id),
      versions: collectBranchVersions(snapshot, current, deps.store.listMessages(current.id)),
    });
  });
}
