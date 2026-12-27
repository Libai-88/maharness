// server/routes/coding-ops.ts —— CodingSession 冲突人工解决、PR 状态同步与批量管理路由（本机自包含）。
import type { Express, Request, Response } from 'express';
import { CodingError } from '../coding/errors';
import type { Store } from '../db';
import {
  abortSessionConflictMerge,
  readSessionConflicts,
  resolveSessionConflicts,
  startSessionConflictMerge,
  type BlockResolution,
} from '../coding/coding-conflict';
import { fetchPullRequestStatus } from '../coding/pr-status';
import type { CodingService } from '../coding/coding-service';
import { tenantIdOf, type RouteDeps } from './shared';

type Deps = RouteDeps & { fetchImpl?: typeof fetch };

function requireWrite(req: Request, res: Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
  res.status(403).json({ error: '编码会话写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
  return false;
}

function sendFail(res: Response, error: unknown): unknown {
  if (error instanceof CodingError) {
    return res.status(error.status).json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
  }
  return res.status(500).json({ error: error instanceof Error ? error.message : String(error), code: 'CODING_INTERNAL' });
}

function emitUpdated(deps: RouteDeps, tenantId: string, codingSessionId: string): void {
  deps.kernel?.bus?.emit({ type: 'coding.updated', ts: Date.now(), data: { tenantId, codingSessionId } } as never);
}

function registerConflictRoutes(app: Express, deps: Deps, service: CodingService): void {
  app.get('/api/coding/sessions/:id/conflicts', (req, res) => {
    try {
      const session = service.getSession(tenantIdOf(req), req.params.id);
      return res.json({ session, ...readSessionConflicts(service.gitWorkspace(), session) });
    } catch (error) {
      return sendFail(res, error);
    }
  });
  app.post('/api/coding/sessions/:id/conflicts/start', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const session = service.getSession(tenantId, req.params.id);
      const body = (req.body ?? {}) as { baseBranch?: string };
      const baseBranch = (body.baseBranch ?? session.baseBranch ?? '').trim();
      if (!baseBranch) throw new CodingError(400, 'BASE_BRANCH_REQUIRED', '请指定要合入的基准分支名');
      const result = startSessionConflictMerge(service.gitWorkspace(), deps.store as unknown as Store, session, baseBranch);
      emitUpdated(deps, tenantId, session.id);
      return res.json({ session: service.getSession(tenantId, session.id), ...result });
    } catch (error) {
      return sendFail(res, error);
    }
  });
  app.post('/api/coding/sessions/:id/conflicts/resolve', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const session = service.getSession(tenantId, req.params.id);
      const body = (req.body ?? {}) as { resolutions?: BlockResolution[]; finish?: boolean };
      const result = resolveSessionConflicts(service.gitWorkspace(), deps.store as unknown as Store, session, body);
      emitUpdated(deps, tenantId, session.id);
      return res.json({ session: service.getSession(tenantId, session.id), ...result });
    } catch (error) {
      return sendFail(res, error);
    }
  });
  app.post('/api/coding/sessions/:id/conflicts/abort', (req, res) => {
    if (!requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const session = service.getSession(tenantId, req.params.id);
      const result = abortSessionConflictMerge(service.gitWorkspace(), session);
      emitUpdated(deps, tenantId, session.id);
      return res.json({ ok: true, ...result });
    } catch (error) {
      return sendFail(res, error);
    }
  });
}

async function handlePrStatus(deps: Deps, service: CodingService, req: Request, res: Response): Promise<unknown> {
  try {
    const tenantId = tenantIdOf(req);
    const session = service.getSession(tenantId, String(req.params.id));
    const body = (req.body ?? {}) as { remote?: string; base?: string; tokenRef?: string };
    const remote = body.remote?.trim() || 'origin';
    const remoteResult = service.gitWorkspace().run(['-C', session.worktreePath, 'remote', 'get-url', remote]);
    if (!remoteResult.ok || !remoteResult.stdout.trim()) {
      throw new CodingError(400, 'GIT_REMOTE_MISSING', `未找到 git 远程仓库：${remote}`);
    }
    const tokenRef = body.tokenRef?.trim() || 'github.token';
    const token = deps.cards?.getVault()?.get(tenantId, tokenRef, {
      codingSessionId: session.id,
      subject: 'pr-status-sync',
    });
    if (!token) throw new CodingError(400, 'GIT_TOKEN_MISSING', `本机密钥保管库缺少 ${tokenRef}，请先登记 GitHub Token`);
    const pr = await fetchPullRequestStatus(deps.fetchImpl ?? fetch, {
      remoteUrl: remoteResult.stdout.trim(),
      token,
      head: session.branch,
      ...(body.base?.trim() ? { base: body.base.trim() } : {}),
    });
    return res.json({ pr, syncedAt: Date.now() });
  } catch (error) {
    return sendFail(res, error);
  }
}

function registerPrStatusRoute(app: Express, deps: Deps, service: CodingService): void {
  app.post('/api/coding/sessions/:id/pr-status', (req, res) => void handlePrStatus(deps, service, req, res));
}

interface BatchBody {
  action?: string;
  ids?: unknown;
  baseBranch?: string;
  confirmBranches?: unknown;
}

function runBatchItem(
  service: CodingService,
  tenantId: string,
  id: string,
  body: BatchBody,
  confirmed: Set<string>,
): Record<string, unknown> {
  try {
    if (body.action === 'cleanup') {
      const target = service.getSession(tenantId, id);
      if (!confirmed.has(target.branch)) throw new CodingError(400, 'CONFIRM_REQUIRED', `缺少分支 ${target.branch} 的复述确认`);
      return { id, ok: true, session: service.cleanupSession(tenantId, id, target.branch) };
    }
    const r = service.requestAction(tenantId, id, 'merge', body.baseBranch ? { baseBranch: body.baseBranch } : {});
    return { id, ok: true, cardId: r.cardId, card: r.card };
  } catch (error) {
    return {
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof CodingError ? error.code : 'CODING_INTERNAL',
    };
  }
}

function registerBatchRoute(app: Express, _deps: RouteDeps, service: CodingService): void {
  app.post('/api/coding/sessions/batch', (req, res) => {
    if (!requireWrite(req, res)) return;
    const body = (req.body ?? {}) as BatchBody;
    if (body.action !== 'cleanup' && body.action !== 'merge') {
      return void res.status(400).json({ error: '批量操作仅支持 cleanup / merge', code: 'INVALID_BATCH_ACTION' });
    }
    const rawIds = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
    const ids = [...new Set(rawIds)];
    if (!ids.length || ids.length > 50) {
      return void res.status(400).json({ error: '批量会话 id 数量须为 1–50 个', code: 'INVALID_BATCH_IDS' });
    }
    const tenantId = tenantIdOf(req);
    const confirmed = new Set(
      Array.isArray(body.confirmBranches) ? body.confirmBranches.filter((x): x is string => typeof x === 'string') : [],
    );
    const results = ids.map((id) => runBatchItem(service, tenantId, id, body, confirmed));
    const succeeded = results.filter((r) => r.ok === true).length;
    return void res.json({ results, succeeded, failed: results.length - succeeded });
  });
}

export function registerCodingOpsRoutes(app: Express, deps: Deps): void {
  const service = deps.coding;
  if (!service) {
    const unavailable = (_req: Request, res: Response) =>
      res.status(503).json({ error: '编码会话服务尚未就绪', code: 'CODING_UNAVAILABLE' });
    app.post('/api/coding/sessions/batch', unavailable);
    return;
  }
  registerConflictRoutes(app, deps, service);
  registerPrStatusRoute(app, deps, service);
  registerBatchRoute(app, deps, service);
}
