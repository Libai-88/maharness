/**
 * server/routes/sessions.ts —— 会话 CRUD / 消息查询 / 批量删除
 */
import type { Express, Request, Response } from 'express';
import { isHiddenMessage } from '../db';
import { decodeMessageCursor } from '../message-cursor';
import { decodeSessionCursor, encodeSessionCursor } from '../session-cursor';
import { sessionPageParams } from './session-list';
import { registerSessionBranchRoutes } from './session-branch';
import { resolveSessionWorkspace, sessionQuotaError } from './session-workspace';
import { tenantIdOf, type RouteDeps } from './shared';

/** 仅收集本租户内确实存在的待删会话 run，作为数据库删除成功后的快照清理边界。 */
function snapshotRunIds(store: RouteDeps['store'], ids: string[], tenantId: string): string[] {
  const seenSessions = new Set<string>();
  const runIds = new Set<string>();
  for (const id of ids) {
    if (seenSessions.has(id)) continue;
    seenSessions.add(id);
    if (!store.getSession(id, tenantId)) continue;
    for (const run of store.runs.list(tenantId, id)) runIds.add(run.id);
  }
  return [...runIds];
}

/** 数据库删除成功后才清理快照；清理失败保留目录，由既有 pruneOlderThan 周期重试。 */
function disposeRunSnapshots(deps: RouteDeps, runIds: readonly string[]): void {
  const snapshots = deps.workspaceSnapshots;
  if (!snapshots || runIds.length === 0) return;
  for (const runId of runIds) {
    try {
      void Promise.resolve(snapshots.disposeRun(runId)).catch(() => undefined);
    } catch {
      /* 清理失败保留目录，等待周期 prune 重试，不影响已完成的数据库删除 */
    }
  }
}

function decorateSessionMessages(
  sessionId: string,
  tenantId: string,
  messages: ReturnType<RouteDeps['store']['listMessages']>,
  deps: RouteDeps,
) {
  const visible = messages.filter((message) => !isHiddenMessage(message.role, message.content));
  const lastByRun = new Map<string, number>();
  visible.forEach((message, index) => {
    if (message.traceId) lastByRun.set(message.traceId, index);
  });
  const views = new Map(deps.store.runs.sessionViews(sessionId, tenantId).map((entry) => [entry.runId, entry]));
  return visible.flatMap((message, index) => {
    const entry = message.traceId ? views.get(message.traceId) : undefined;
    if (!entry || index !== lastByRun.get(entry.runId)) return [message];
    if (message.role === 'assistant' && !message.toolCalls?.length) return [{ ...message, view: entry.view }];
    return [
      message,
      {
        id: `view-${entry.runId}`,
        sessionId,
        role: 'assistant' as const,
        content: null,
        traceId: entry.runId,
        createdAt: entry.createdAt,
        view: entry.view,
      },
    ];
  });
}

function sessionMessages(sessionId: string, tenantId: string, deps: RouteDeps) {
  const session = deps.store.getSession(sessionId, tenantId);
  if (!session) return undefined;
  return decorateSessionMessages(session.id, tenantId, deps.store.listMessages(session.id), deps);
}

type SessionPageQuery = NonNullable<ReturnType<typeof sessionPageParams>>;

function cursorPageResult(
  store: RouteDeps['store'],
  tenantId: string,
  page: SessionPageQuery,
  workspaceId: string | undefined,
): { status: number; body: Record<string, unknown> } {
  if (page.offsetProvided) return { status: 400, body: { error: 'cursor 与 offset 不能同时使用' } };
  const cursor = page.cursor ? decodeSessionCursor(page.cursor) : undefined;
  if (page.cursor && !cursor) return { status: 400, body: { error: '游标无效' } };
  const scope = page.workspaceId ?? workspaceId;
  const result = store.listSessionsCursorPage(tenantId, page.limit, scope, cursor ?? undefined);
  const last = result.sessions.at(-1);
  return {
    status: 200,
    body: {
      sessions: result.sessions,
      total: cursor ? undefined : store.countSessionsScoped(tenantId, scope),
      nextCursor: result.hasMore && last ? encodeSessionCursor(last) : null,
      hasMore: result.hasMore,
    },
  };
}

/** 读路由独立注册：分页与单条查询在 registerSessionRoutes 外，避免主注册函数继续变长。 */
function registerSessionReadRoutes(app: Express, deps: RouteDeps): void {
  const { store } = deps;
  app.get('/api/sessions', (req, res) => {
    const page = sessionPageParams(req);
    const workspaceId =
      typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim() ? req.query.workspaceId.trim() : undefined;
    if (!page) {
      return res.json(
        workspaceId ? store.listSessionsPage(tenantIdOf(req), undefined, 0, workspaceId) : store.listSessions(tenantIdOf(req)),
      );
    }
    if (page.cursor !== undefined) {
      const r = cursorPageResult(store, tenantIdOf(req), page, workspaceId);
      return res.status(r.status).json(r.body);
    }
    res.json(store.listSessionsPage(tenantIdOf(req), page.limit, page.offset, page.workspaceId ?? workspaceId));
  });
  app.get('/api/sessions/search', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (Array.from(query).length < 2) return res.status(400).json({ error: '搜索词至少 2 个字符' });
    const tenantId = tenantIdOf(req);
    const workspaceId =
      typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim() ? req.query.workspaceId.trim() : undefined;
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(req.query.limit) || 20)));
    const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
    const hits = store.searchSessions(query, tenantId, workspaceId, limit, includeArchived);
    const results = hits
      .map((hit) => ({ ...hit, session: store.getSession(hit.sessionId, tenantId) }))
      .filter((hit) => hit.session !== undefined);
    res.json({ query, results });
  });
  app.get('/api/sessions/:id', (req, res) => {
    const session = store.getSession(req.params.id, tenantIdOf(req));
    if (!session) return res.status(404).json({ error: '会话不存在' });
    res.json(session);
  });
}

function registerSessionMessageRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/sessions/:id/messages', (req, res) => {
    // 前端展示过滤：隐藏发送序列中的注入消息（失败教训/长期记忆/英文提醒/角色移交/续跑提示）
    // ——它们是 harness 内部上下文工程，不是用户可见的对话内容；
    // 组装（chat 端点）保留它们以保证 L3 前缀缓存逐字节延续。
    const rawLimit = req.query.limit;
    const rawBefore = req.query.before;
    if (rawLimit === undefined && rawBefore === undefined) {
      const messages = sessionMessages(req.params.id, tenantIdOf(req), deps);
      if (!messages) return res.status(404).json({ error: '会话不存在' });
      return res.json(messages);
    }
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(rawLimit) || 200)));
    const before = (typeof rawBefore === 'string' && rawBefore ? decodeMessageCursor(rawBefore) : null) ?? undefined;
    if (rawBefore !== undefined && !before) return res.status(400).json({ error: '消息游标无效' });
    const session = deps.store.getSession(req.params.id, tenantIdOf(req));
    if (!session) return res.status(404).json({ error: '会话不存在' });
    const page = deps.store.listMessagesPage(session.id, limit, before);
    res.json({
      messages: decorateSessionMessages(session.id, tenantIdOf(req), page.messages, deps),
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      totalCost: page.totalCost,
    });
  });
}

function createSessionRoute(req: Request, res: Response, deps: RouteDeps): void {
  const model = String(req.body?.model ?? '');
  const provider = String(req.body?.provider ?? '');
  const tenantId = tenantIdOf(req);
  const quotaError = sessionQuotaError(deps, tenantId);
  if (quotaError) return void res.status(429).json({ error: quotaError });
  const workspace = resolveSessionWorkspace(req.body?.workspaceId, deps, tenantId);
  if (!workspace.ok) return void res.status(400).json({ error: workspace.error });
  const agentMode = req.body?.agentMode;
  if (agentMode !== undefined && !['minimal', 'standard', 'full'].includes(String(agentMode)))
    return void res.status(400).json({ error: 'agentMode 仅支持 minimal / standard / full' });
  res.json(deps.store.createSession(model, provider, tenantId, workspace.path, workspace.workspaceId, agentMode));
}

type SessionPatch = Parameters<RouteDeps['store']['updateSession']>[1];

function sessionPatch(body: {
  title?: unknown;
  model?: unknown;
  provider?: unknown;
  mode?: unknown;
  agentMode?: unknown;
  role?: unknown;
  archived?: unknown;
  pinned?: unknown;
}): SessionPatch {
  return {
    ...(typeof body.title === 'string' ? { title: body.title } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(typeof body.provider === 'string' ? { provider: body.provider } : {}),
    ...(typeof body.mode === 'string' ? { mode: body.mode, planPending: body.mode === 'plan' ? 1 : 0 } : {}),
    ...(typeof body.agentMode === 'string' ? { agentMode: body.agentMode as SessionPatch['agentMode'] } : {}),
    ...(typeof body.role === 'string' ? { role: body.role } : {}),
    ...(body.archived !== undefined ? { archived: body.archived ? 1 : 0 } : {}),
    ...(body.pinned !== undefined ? { pinned: body.pinned ? 1 : 0 } : {}),
  };
}

function patchSessionRoute(req: Request, res: Response, store: RouteDeps['store']): void {
  const tenantId = tenantIdOf(req);
  const session = store.getSession(String(req.params.id), tenantId);
  if (!session) return void res.status(404).json({ error: '会话不存在' });
  const body = req.body ?? {};
  const { mode, agentMode, archived, pinned } = body;
  if (mode !== undefined && !['normal', 'plan', 'goal'].includes(String(mode))) {
    return void res.status(400).json({ error: 'mode 仅支持 normal / plan / goal' });
  }
  if (agentMode !== undefined && !['minimal', 'standard', 'full'].includes(String(agentMode))) {
    return void res.status(400).json({ error: 'agentMode 仅支持 minimal / standard / full' });
  }
  for (const [k, v] of [
    ['archived', archived],
    ['pinned', pinned],
  ] as const) {
    if (v !== undefined && v !== 0 && v !== 1 && v !== false && v !== true) {
      return void res.status(400).json({ error: `${k} 仅支持 0/1` });
    }
  }
  store.updateSession(session.id, sessionPatch(body));
  res.json(store.getSession(session.id, tenantId));
}

export function registerSessionRoutes(app: Express, deps: RouteDeps): void {
  const { store } = deps;
  registerSessionReadRoutes(app, deps);
  registerSessionMessageRoutes(app, deps);
  registerSessionBranchRoutes(app, deps);

  app.post('/api/sessions', (req, res) => createSessionRoute(req, res, deps));

  app.patch('/api/sessions/:id', (req, res) => patchSessionRoute(req, res, store));

  app.delete('/api/sessions/:id', (req, res) => {
    const tenantId = tenantIdOf(req);
    if (!store.getSession(req.params.id, tenantId)) return res.status(404).json({ error: '会话不存在' });
    const runIds = snapshotRunIds(store, [req.params.id], tenantId);
    const removed = store.deleteSessions([req.params.id], tenantId);
    if (removed > 0) disposeRunSnapshots(deps, runIds);
    res.json({ ok: true });
  });

  // 批量删除会话（事务原子；前端批量管理用）
  app.post('/api/sessions/batch-delete', (req, res) => {
    const tenantId = tenantIdOf(req);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === 'string').slice(0, 500) : [];
    if (ids.length === 0) return res.status(400).json({ error: '缺少 ids' });
    const runIds = snapshotRunIds(store, ids, tenantId);
    const removed = store.deleteSessions(ids, tenantId);
    if (removed > 0) disposeRunSnapshots(deps, runIds);
    res.json({ ok: true, removed });
  });
}
