/**
 * goal-plan 插件 API 路由（GET / PUT /plan、POST /plan/reorder、POST /plan/cancel）与 LLM 修订工具。
 * 注意：server 分发 `/api/plugins/:pluginId` 时 req.path 保留 mount 段（如 /plan、/plan/reorder）；
 * responses schema 查找键为 `METHOD /<去掉首段后的路径>`，即 `PUT /`、`POST /reorder`、`POST /cancel`。
 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { cancelPlan, editPlanSteps, ensurePlanIds, MAX_PLAN_STEPS, reorderPlan, type EditPlanResult } from './edit';
import type { PlanState, StepStatus } from './store';

export interface PlanRouteDeps {
  getPlan: (key: string) => PlanState | undefined;
  putPlan: (key: string, plan: PlanState) => void;
  notify: (key: string) => void;
}

interface ReqLike {
  method?: string;
  path?: string;
  query?: Record<string, unknown>;
  body?: unknown;
  tenantId?: string;
}

interface ResLike {
  json: (v: unknown) => unknown;
  status: (n: number) => { json: (v: unknown) => unknown };
}

const OK_PLAN_SCHEMA = {
  type: 'object',
  required: ['ok', 'plan'],
  properties: { ok: { type: 'boolean' }, plan: { type: ['object', 'null'] } },
} as const;

export const PLAN_API_RESPONSES: Record<string, Record<string, unknown>> = {
  'GET /': { type: 'object', required: ['plan'], properties: { plan: { type: ['object', 'null'] } } },
  'GET /plan': { type: 'object', required: ['plan'], properties: { plan: { type: ['object', 'null'] } } },
  'PUT /': OK_PLAN_SCHEMA,
  'PUT /plan': OK_PLAN_SCHEMA,
  'POST /reorder': OK_PLAN_SCHEMA,
  'POST /plan/reorder': OK_PLAN_SCHEMA,
  'POST /cancel': OK_PLAN_SCHEMA,
  'POST /plan/cancel': OK_PLAN_SCHEMA,
};

function keyOf(req: ReqLike, sessionId: string): string {
  return `${req.tenantId ?? 'default'}\u0000${sessionId}`;
}

function applyEditResult(deps: PlanRouteDeps, key: string, res: ResLike, result: EditPlanResult): unknown {
  if (!result.ok) {
    const status = result.code === 'PLAN_REVISION_CONFLICT' ? 409 : 400;
    return res.status(status).json({ ok: false, code: result.code, error: result.error, currentRevision: result.currentRevision });
  }
  deps.putPlan(key, result.plan);
  deps.notify(key);
  return res.json({ ok: true, plan: result.plan });
}

function handleUpdate(deps: PlanRouteDeps, req: ReqLike, res: ResLike, key: string, sessionId: string): unknown {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const existing = deps.getPlan(key);
  if (!existing) return res.status(404).json({ ok: false, code: 'PLAN_NOT_FOUND', error: `会话 ${sessionId} 暂无计划` });
  if (body.steps !== undefined && !Array.isArray(body.steps)) {
    return res.status(400).json({ ok: false, code: 'PLAN_STEPS_INVALID', error: 'steps 必须是数组' });
  }
  return applyEditResult(
    deps,
    key,
    res,
    editPlanSteps(existing, {
      ...(body.objective !== undefined ? { objective: String(body.objective) } : {}),
      steps: Array.isArray(body.steps)
        ? (body.steps as Array<{ id?: string; title: string; status?: StepStatus; note?: string }>)
        : existing.steps,
      ...(Number.isFinite(body.expectedRevision) ? { expectedRevision: Number(body.expectedRevision) } : {}),
      actor: 'user',
      ...(body.reason !== undefined ? { reason: String(body.reason) } : {}),
    }),
  );
}

function handleReorder(deps: PlanRouteDeps, req: ReqLike, res: ResLike, key: string): unknown {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const existing = deps.getPlan(key);
  if (!existing) return res.status(404).json({ ok: false, code: 'PLAN_NOT_FOUND', error: '该会话暂无计划' });
  const order = Array.isArray(body.order) ? body.order.map(String) : Array.isArray(body.orderIds) ? body.orderIds.map(String) : [];
  return applyEditResult(
    deps,
    key,
    res,
    reorderPlan(existing, order, Number.isFinite(body.expectedRevision) ? Number(body.expectedRevision) : undefined),
  );
}

function handleCancel(deps: PlanRouteDeps, req: ReqLike, res: ResLike, key: string): unknown {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const existing = deps.getPlan(key);
  if (!existing) return res.status(404).json({ ok: false, code: 'PLAN_NOT_FOUND', error: '该会话暂无计划' });
  return applyEditResult(
    deps,
    key,
    res,
    cancelPlan(
      existing,
      body.reason !== undefined ? String(body.reason) : undefined,
      Number.isFinite(body.expectedRevision) ? Number(body.expectedRevision) : undefined,
    ),
  );
}

type PlanRoute = 'plan' | 'reorder' | 'cancel' | 'unknown';

function canonicalRoute(path: string | undefined): PlanRoute {
  const trimmed = (path || '/').replace(/\/+$/, '');
  if (trimmed === '' || trimmed === '/plan') return 'plan';
  if (trimmed === '/reorder' || trimmed === '/plan/reorder') return 'reorder';
  if (trimmed === '/cancel' || trimmed === '/plan/cancel') return 'cancel';
  return 'unknown';
}

function readSessionId(req: ReqLike): string {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return String(req.query?.sessionId ?? body.sessionId ?? '').trim();
}

function handleGetPlan(deps: PlanRouteDeps, req: ReqLike, res: ResLike, sessionId: string): unknown {
  const found = sessionId ? deps.getPlan(keyOf(req, sessionId)) : undefined;
  return res.json({ plan: found ? ensurePlanIds(found) : null });
}

export function createPlanRouter(deps: PlanRouteDeps) {
  return async (req: ReqLike, res: ResLike): Promise<unknown> => {
    const route = canonicalRoute(req.path);
    const method = (req.method ?? 'GET').toUpperCase();
    const sessionId = readSessionId(req);
    if (route === 'plan' && method === 'GET') return handleGetPlan(deps, req, res, sessionId);
    if (!sessionId) return res.status(400).json({ ok: false, error: '缺少 sessionId 查询参数' });
    const key = keyOf(req, sessionId);
    if (method === 'PUT' && route === 'plan') return handleUpdate(deps, req, res, key, sessionId);
    if (method === 'POST' && route === 'reorder') return handleReorder(deps, req, res, key);
    if (method === 'POST' && route === 'cancel') return handleCancel(deps, req, res, key);
    return res.status(405).json({ error: `不支持的方法或路径：${method} ${req.path ?? '/'}` });
  };
}

export interface PlanToolDeps extends PlanRouteDeps {
  sessionKey: (tctx: { tenantId?: string; sessionId?: string }) => string;
}

async function runReplanTool(
  deps: PlanToolDeps,
  args: { objective?: string; reason?: string; steps?: Array<{ id?: string; title: string; status?: StepStatus }> },
  tctx: ToolContext,
) {
  const key = deps.sessionKey(tctx);
  const existing = deps.getPlan(key);
  if (!existing) return { ok: false, error: '还没有计划，请先 create_plan' };
  const normalized = ensurePlanIds(existing);
  const inputSteps = (args.steps ?? []).map((s) => {
    const match = s.id ? normalized.steps.find((o) => o.id === s.id) : normalized.steps.find((o) => o.title === s.title.trim());
    return { ...s, ...(match && !s.status ? { status: match.status } : {}) };
  });
  const result = editPlanSteps(normalized, { objective: args.objective, steps: inputSteps, actor: 'agent', reason: args.reason });
  if (!result.ok) return { ok: false, error: result.error };
  deps.putPlan(key, result.plan);
  deps.notify(key);
  return {
    ok: true,
    data: { total: result.plan.steps.length, revision: result.plan.revision, steps: result.plan.steps.map((s) => s.title).join(' → ') },
  };
}

async function runCancelTool(deps: PlanToolDeps, args: { reason?: string }, tctx: ToolContext) {
  const reason = String(args.reason ?? '').trim();
  if (!reason) return { ok: false, error: '取消计划必须提供 reason 说明原因' };
  const key = deps.sessionKey(tctx);
  const existing = deps.getPlan(key);
  if (!existing) return { ok: false, error: '还没有计划' };
  const result = cancelPlan(existing, reason);
  if (!result.ok) return { ok: false, error: result.error };
  deps.putPlan(key, result.plan);
  deps.notify(key);
  return {
    ok: true,
    data: {
      status: 'cancelled',
      revision: result.plan.revision,
      preservedDone: result.plan.steps.filter((s) => s.status === 'done').length,
    },
  };
}

function registerReplanTool(ctx: PluginContext, deps: PlanToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'replan_goal',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      description: '修订当前目标计划：调整步骤标题、新增/删除未完成步骤、重排顺序或更新目标。已完成步骤默认保留进度，可附调整原因。',
      outputSchema: {
        type: 'object',
        required: ['total', 'revision'],
        properties: { total: { type: 'integer' }, revision: { type: 'integer' }, steps: { type: 'string' } },
      },
      parameters: {
        type: 'object',
        properties: {
          objective: { type: 'string' },
          reason: { type: 'string', description: '本次调整原因（记录进计划便于审计）' },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_PLAN_STEPS,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked'] },
              },
              required: ['title'],
            },
          },
        },
        required: ['steps'],
      },
      handler: (
        args: { objective?: string; reason?: string; steps?: Array<{ id?: string; title: string; status?: StepStatus }> },
        tctx: ToolContext,
      ) => runReplanTool(deps, args, tctx),
    },
  });
}

function registerCancelTool(ctx: PluginContext, deps: PlanToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'cancel_plan',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      description: '取消当前已过时或用户要求放弃的目标计划：未完成步骤标记为 cancelled，已完成步骤保留成果。',
      outputSchema: {
        type: 'object',
        required: ['status', 'revision'],
        properties: { status: { type: 'string' }, revision: { type: 'integer' }, preservedDone: { type: 'integer' } },
      },
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: '取消原因（必填，便于追溯）' } },
        required: ['reason'],
      },
      handler: (args: { reason?: string }, tctx: ToolContext) => runCancelTool(deps, args, tctx),
    },
  });
}

export function registerPlanExtraTools(ctx: PluginContext, deps: PlanToolDeps): void {
  registerReplanTool(ctx, deps);
  registerCancelTool(ctx, deps);
}
