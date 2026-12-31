import type { Express, Request } from 'express';
import type { RunRecord } from '../../kernel/run';
import { RunError, type RunService } from '../run-service';
import { tenantIdOf, type RouteDeps } from './shared';
import { streamRunEvents } from './runs';
import type { CreateRunInput } from '../run/create';
import { parseRunPreferences } from './run-preferences';
import { legacyMessageText } from './run-input';

function legacyChatInput(
  body: Record<string, unknown>,
  principalRole: RunRecord['principalRole'],
  requestKey: string | undefined,
  message: string,
): CreateRunInput {
  return {
    message,
    images: body.images as string[] | undefined,
    model: body.model as string | undefined,
    provider: body.provider as string | undefined,
    principalRole,
    requestKey,
    budgetPolicy: body.budgetPolicy as CreateRunInput['budgetPolicy'],
    budgetUsd: body.budgetUsd as number | undefined,
    ...parseRunPreferences(body),
  };
}

type ChatSession = NonNullable<ReturnType<RouteDeps['store']['getSession']>>;

function createOrResumeLegacyRun(
  store: RouteDeps['store'],
  service: RunService,
  tenant: string,
  session: ChatSession,
  body: Record<string, unknown>,
  role: Parameters<RunService['resume']>[2],
  requestKey: string | undefined,
): RunRecord {
  if (body.resume) {
    const prior = store.runs.list(tenant, session.id).find((run) => !run.parentId && run.status === 'interrupted');
    if (!prior) throw new RunError(409, 'LEGACY_CHECKPOINT', '旧断点仅供查看；请确认已发生的操作后发起新任务');
    return service.resume(prior.id, tenant, role);
  }
  if (
    (body.model !== undefined && (typeof body.model !== 'string' || !body.model.trim())) ||
    (body.provider !== undefined && (typeof body.provider !== 'string' || !body.provider.trim()))
  )
    throw new RunError(400, 'INVALID_MODEL', '模型与供应商标识必须为有效文本');
  if (body.systemPrompt !== undefined) throw new RunError(400, 'UNSUPPORTED_OVERRIDE', '请通过用户规则配置提示词');
  return service.create(session, legacyChatInput(body, role, requestKey, legacyMessageText(body)));
}

/** Legacy transport uses the same durable runtime and authorization as /api/v2. */
export function registerChatRoutes(app: Express, deps: RouteDeps, service: RunService): void {
  app.get('/api/sessions/:id/checkpoint', (req, res) => {
    const session = deps.store.getSession(String(req.params.id), tenantIdOf(req));
    if (!session) return res.status(404).json({ error: '会话不存在' });
    const cp = deps.store.loadCheckpoint(session.id);
    res.json({
      exists: !!cp,
      legacy: true,
      resumable: false,
      schemaVersion: cp?.schemaVersion ?? null,
      turn: cp?.turn ?? 0,
      historyMessages: cp?.history.length ?? 0,
      objective: cp?.task?.objective,
      history: cp?.history,
      createdAt: cp?.createdAt ?? 0,
    });
  });
  app.post('/api/sessions/:id/chat', (req, res, next) => {
    try {
      const tenant = tenantIdOf(req);
      const session = deps.store.getSession(String(req.params.id), tenant);
      if (!session) throw new RunError(404, 'SESSION_NOT_FOUND', '会话不存在');
      const role = (req as Request & { apiRole?: 'admin' | 'member' | 'readonly' }).apiRole;
      const body = req.body ?? {};
      if (deps.sseLimiter && !deps.sseLimiter.tryAcquire(res)) {
        res.setHeader('Retry-After', '15');
        throw new RunError(429, 'SSE_CAPACITY', '事件订阅数已达上限');
      }
      res.on('close', () => deps.sseLimiter?.release(res));
      const run = createOrResumeLegacyRun(deps.store, service, tenant, session, body, role, req.get('Idempotency-Key'));
      streamRunEvents(req, res, run, deps, service);
    } catch (error) {
      deps.sseLimiter?.release(res);
      if (error instanceof RunError) res.status(error.status).json({ error: error.message, code: error.code });
      else next(error);
    }
  });
}
