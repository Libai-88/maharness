import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginContext, ToolContext, ToolDef } from '../../../kernel/plugin-api';
import { createPlanRouter, registerPlanExtraTools, type PlanRouteDeps, type PlanToolDeps } from '../plan-api';

function toolsOf(deps: PlanToolDeps): Record<string, ToolDef> {
  const tools: Record<string, ToolDef> = {};
  const ctx = {
    register: (entry: { kind: string; tool?: ToolDef }) => {
      if (entry.kind === 'tool' && entry.tool) tools[entry.tool.name] = entry.tool;
    },
  } as unknown as PluginContext;
  registerPlanExtraTools(ctx, deps);
  return tools;
}
import type { PlanState } from '../store';

function fakeRes() {
  const out: { statusCode: number; body?: unknown } = { statusCode: 200 };
  const res = {
    status(n: number) {
      out.statusCode = n;
      return {
        json: (v: unknown) => {
          out.body = v;
          return v;
        },
      };
    },
    json(v: unknown) {
      out.body = v;
      return v;
    },
  };
  return { res, out };
}

function setup(): { map: Map<string, PlanState>; notified: string[]; deps: PlanRouteDeps } {
  const map = new Map<string, PlanState>();
  const notified: string[] = [];
  return {
    map,
    notified,
    deps: {
      getPlan: (k) => map.get(k),
      putPlan: (k, p) => void map.set(k, structuredClone(p)),
      notify: (k) => void notified.push(k),
    },
  };
}

const initial: PlanState = {
  objective: '测试目标',
  steps: [
    { title: '第一步', status: 'done', note: 'ok' },
    { title: '第二步', status: 'pending' },
  ],
  current: 1,
  completed: false,
  createdAt: 1,
  revision: 0,
};

test('plan router：GET 读取、PUT 乐观锁编辑与 409 冲突、POST reorder/cancel 全链路', async () => {
  const { map, notified, deps } = setup();
  map.set('default\0sess-1', structuredClone(initial));
  const router = createPlanRouter(deps);

  const g = fakeRes();
  await router({ method: 'GET', path: '/plan', query: { sessionId: 'sess-1' }, tenantId: 'default' }, g.res);
  assert.equal(g.out.statusCode, 200);
  const planGot = (g.out.body as { plan: PlanState }).plan;
  assert.deepEqual(
    planGot.steps.map((s) => s.id),
    ['s1', 's2'],
  );

  const putOk = fakeRes();
  await router(
    {
      method: 'PUT',
      path: '/plan',
      query: { sessionId: 'sess-1' },
      tenantId: 'default',
      body: {
        expectedRevision: 0,
        steps: [
          { id: 's2', title: '第二步优先' },
          { id: 's1', title: '第一步' },
        ],
      },
    },
    putOk.res,
  );
  assert.equal(putOk.out.statusCode, 200);
  assert.equal((putOk.out.body as { plan: PlanState }).plan.revision, 1);
  assert.equal(notified.length, 1);

  const putConflict = fakeRes();
  await router(
    {
      method: 'PUT',
      path: '/plan',
      query: { sessionId: 'sess-1' },
      tenantId: 'default',
      body: { expectedRevision: 0, steps: [{ title: '覆盖' }] },
    },
    putConflict.res,
  );
  assert.equal(putConflict.out.statusCode, 409);
  assert.equal((putConflict.out.body as { code: string }).code, 'PLAN_REVISION_CONFLICT');

  const reord = fakeRes();
  await router(
    { method: 'POST', path: '/plan/reorder', query: { sessionId: 'sess-1' }, body: { order: ['s1', 's2'], expectedRevision: 1 } },
    reord.res,
  );
  assert.equal(reord.out.statusCode, 200);

  const canc = fakeRes();
  await router(
    { method: 'POST', path: '/plan/cancel', query: { sessionId: 'sess-1' }, body: { reason: '暂停需求', expectedRevision: 2 } },
    canc.res,
  );
  assert.equal(canc.out.statusCode, 200);
  assert.equal(map.get('default\0sess-1')!.status, 'cancelled');

  const missing = fakeRes();
  await router({ method: 'PUT', path: '/plan', query: {}, body: { steps: [{ title: 'x' }] } }, missing.res);
  assert.equal(missing.out.statusCode, 400);
});

test('LLM replan_goal / cancel_plan 工具：重排修订保留已完成状态，取消需原因', async () => {
  const { map, deps } = setup();
  const key = 'default\0s9';
  map.set(key, structuredClone(initial));
  const tools = toolsOf({
    ...deps,
    sessionKey: (tctx) => `${tctx.tenantId ?? 'default'}\u0000${tctx.sessionId ?? '_default'}`,
  });
  const replan = tools.replan_goal!;
  const cancel = tools.cancel_plan!;
  assert.equal(replan!.name, 'replan_goal');
  assert.equal(cancel!.name, 'cancel_plan');
  const tctx = { tenantId: 'default', sessionId: 's9' } as ToolContext;

  const r = await replan!.handler!({ steps: [{ title: '第二步' }, { title: '第一步' }], reason: '调整优先级' }, tctx);
  assert.equal(r.ok, true);
  const after = map.get(key)!;
  assert.equal(after.steps[1]!.status, 'done', '按标题匹配保留原步骤已完成状态');
  assert.equal(after.lastEditReason, '调整优先级');

  const badCancel = await cancel!.handler!({}, tctx);
  assert.equal(badCancel.ok, false);
  const goodCancel = await cancel!.handler!({ reason: '用户暂停' }, tctx);
  assert.equal(goodCancel.ok, true);
  assert.equal(map.get(key)!.status, 'cancelled');
});
