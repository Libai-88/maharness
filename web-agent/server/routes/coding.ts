// server/routes/coding.ts —— 本地 CodingSession API（持久 worktree、轮次、diff、审批动作）。
import type { Express, Request, Response } from 'express';
import { tenantIdOf, type RouteDeps } from './shared';
import { CodingError } from '../coding/errors';
import type { CodingService, StartCodingSessionInput, StartRoundInput } from '../coding/coding-service';
import { type ActionInput, type CodingAction, isCodingAction } from '../coding/coding-actions';

interface CodingRouteContext {
  service: CodingService | undefined;
  deps: RouteDeps;
  requireService: (res: Response) => boolean;
  requireWrite: (req: Request, res: Response) => boolean;
  fail: (res: Response, error: unknown) => unknown;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function pickStrings<R extends object>(source: Record<string, unknown>, keys: string[]): R {
  return Object.fromEntries(keys.filter((key) => typeof source[key] === 'string').map((key) => [key, source[key]])) as R;
}

function sessionInputOf(body: Record<string, unknown>): StartCodingSessionInput {
  const input = pickStrings<StartCodingSessionInput>(body, ['workspaceId', 'workspacePath', 'title', 'baseBranch', 'sessionId']);
  return input;
}

function roundInputOf(body: Record<string, unknown>): StartRoundInput {
  return {
    ...pickStrings<StartRoundInput>(body, ['objective', 'engineId']),
    ...(typeof body.timeoutMinutes === 'number' ? { timeoutMinutes: body.timeoutMinutes } : {}),
  };
}

function actionInputOf(body: Record<string, unknown>): ActionInput {
  return {
    ...pickStrings<ActionInput>(body, ['remote', 'tokenRef', 'baseBranch', 'title', 'body']),
    ...(typeof body.deleteRemote === 'boolean' ? { deleteRemote: body.deleteRemote } : {}),
  };
}

function registerSessionListRoute(app: Express, ctx: CodingRouteContext): void {
  app.get('/api/coding/sessions', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const rawStatus = typeof req.query.status === 'string' ? req.query.status : 'all';
      if (rawStatus !== 'all' && rawStatus !== 'active' && rawStatus !== 'merged') {
        return res.status(400).json({ error: '会话状态筛选只支持 all / active / merged', code: 'INVALID_SESSION_STATUS' });
      }
      return res.json({ sessions: ctx.service.listSessions(tenantIdOf(req), { q, status: rawStatus }) });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });
}

function registerSessionRoutes(app: Express, ctx: CodingRouteContext): void {
  registerSessionListRoute(app, ctx);
  app.post('/api/coding/sessions', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const tenantId = tenantIdOf(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const chatSessionId = textOf(body.sessionId)?.trim();
      if (chatSessionId && !ctx.deps.store.getSession(chatSessionId, tenantId)) {
        return res.status(404).json({ error: '关联聊天会话不存在', code: 'CHAT_SESSION_NOT_FOUND' });
      }
      const input = sessionInputOf({ ...body, ...(chatSessionId ? { sessionId: chatSessionId } : {}) });
      return res.json({ session: ctx.service.startSession(tenantId, input) });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.get('/api/coding/sessions/:id', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const tenantId = tenantIdOf(req);
      const session = ctx.service.getSession(tenantId, req.params.id);
      return res.json({ session, rounds: ctx.service.getRounds(tenantId, req.params.id) });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.get('/api/coding/sessions/:id/diff', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const { session, ...diff } = ctx.service.getDiff(tenantIdOf(req), req.params.id);
      return res.json({ session, diff });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.delete('/api/coding/sessions/:id', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const session = ctx.service.cleanupSession(tenantIdOf(req), req.params.id, body.confirmBranch);
      return res.json({ ok: true, session });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });
}

function registerRoundRoutes(app: Express, ctx: CodingRouteContext): void {
  app.post('/api/coding/sessions/:id/rounds', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const round = ctx.service.startRound(tenantIdOf(req), req.params.id, roundInputOf((req.body ?? {}) as Record<string, unknown>));
      return res.json({ round });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.post('/api/coding/sessions/:id/rounds/:roundId/finish', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const summary = typeof req.body?.summary === 'string' ? req.body.summary : undefined;
      const round = ctx.service.finishRound(tenantIdOf(req), req.params.id, req.params.roundId, { summary });
      return res.json({ round });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.post('/api/coding/sessions/:id/rounds/:roundId/cancel', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      return res.json({ round: ctx.service.cancelRound(tenantIdOf(req), req.params.id, req.params.roundId) });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.get('/api/coding/sessions/:id/rounds/:roundId/diff', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service) return;
    try {
      const tenantId = tenantIdOf(req);
      const session = ctx.service.getSession(tenantId, req.params.id);
      const diff = ctx.service.getRoundDiff(tenantId, req.params.id, req.params.roundId);
      return res.json({ session, diff });
    } catch (error) {
      return ctx.fail(res, error);
    }
  });

  app.post('/api/coding/sessions/:id/rounds/:roundId/rollback', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      return res.json(ctx.service.rollbackRound(tenantIdOf(req), req.params.id, req.params.roundId, body.confirm === true));
    } catch (error) {
      return ctx.fail(res, error);
    }
  });
}

function registerActionRoutes(app: Express, ctx: CodingRouteContext): void {
  app.post('/api/coding/sessions/:id/actions/:action', (req, res) => {
    if (!ctx.requireService(res) || !ctx.service || !ctx.requireWrite(req, res)) return;
    try {
      const action = req.params.action as CodingAction;
      if (!isCodingAction(action)) {
        return res.status(400).json({ error: '不支持的编码动作', code: 'INVALID_ACTION' });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      return res.json(ctx.service.requestAction(tenantIdOf(req), req.params.id, action, actionInputOf(body)));
    } catch (error) {
      return ctx.fail(res, error);
    }
  });
}

export function registerCodingRoutes(app: Express, deps: RouteDeps): void {
  const service = deps.coding;
  const ctx: CodingRouteContext = {
    service,
    deps,
    requireService: (res) => {
      if (service) return true;
      res.status(503).json({ error: '编码会话服务尚未就绪', code: 'CODING_UNAVAILABLE' });
      return false;
    },
    requireWrite: (req, res) => {
      if ((req as Request & { apiRole?: string }).apiRole !== 'readonly') return true;
      res.status(403).json({ error: '编码会话写操作需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
      return false;
    },
    fail: (res, error) => {
      if (error instanceof CodingError) {
        return res
          .status(error.status)
          .json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
      }
      return res.status(500).json({ error: error instanceof Error ? error.message : String(error), code: 'CODING_INTERNAL' });
    },
  };
  registerSessionRoutes(app, ctx);
  registerRoundRoutes(app, ctx);
  registerActionRoutes(app, ctx);
}
