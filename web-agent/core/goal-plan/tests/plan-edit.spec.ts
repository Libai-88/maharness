import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cancelPlan, editPlanSteps, reorderPlan } from '../edit';
import { loadPlans, savePlans, type PlanState } from '../store';

function basePlan(): PlanState {
  return {
    objective: '交付新版本',
    steps: [
      { id: 's1', title: '设计接口', status: 'done', note: '接口已评审通过' },
      { id: 's2', title: '实现后端', status: 'in_progress', note: '编写中' },
      { id: 's3', title: '编写测试', status: 'pending' },
      { id: 's4', title: '发布上线', status: 'blocked', blockedReason: '等待审批' },
    ],
    current: 1,
    completed: false,
    createdAt: 1000,
    updatedAt: 1000,
    revision: 3,
    status: 'active',
  };
}

test('editPlanSteps 乐观锁冲突拒绝，正常编辑保留已完成进度与 note', () => {
  const plan = basePlan();
  const conflict = editPlanSteps(plan, { expectedRevision: 1, steps: plan.steps });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.equal(conflict.code, 'PLAN_REVISION_CONFLICT');
    assert.equal(conflict.currentRevision, 3);
  }

  const res = editPlanSteps(plan, {
    expectedRevision: 3,
    objective: '交付稳定版本',
    actor: 'user',
    steps: [{ id: 's2', title: '实现后端（含限流）' }, { id: 's1', title: '设计接口' }, { title: '补充文档' }],
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.plan.revision, 4);
  assert.equal(res.plan.objective, '交付稳定版本');
  assert.equal(res.plan.steps[0]!.id, 's2');
  assert.equal(res.plan.steps[0]!.status, 'in_progress');
  assert.equal(res.plan.steps[1]!.id, 's1');
  assert.equal(res.plan.steps[1]!.status, 'done');
  assert.equal(res.plan.steps[1]!.note, '接口已评审通过');
  assert.ok(res.plan.steps[2]!.id && !['s1', 's2', 's3', 's4'].includes(res.plan.steps[2]!.id));
  assert.equal(res.plan.current, 0);
  assert.equal(plan.revision, 3, '不可变更新不得修改原对象');
});

test('editPlanSteps 边界校验：空标题、超长列表拒绝；取消后的计划被编辑自动恢复 active', () => {
  const cancelled = cancelPlan(basePlan(), '需求变更', 3, 2000);
  assert.equal(cancelled.ok, true);
  if (!cancelled.ok) return;
  assert.equal(cancelled.plan.status, 'cancelled');
  const revived = editPlanSteps(cancelled.plan, { expectedRevision: 4, steps: [{ title: '新方向第一步' }] });
  assert.equal(revived.ok, true);
  if (revived.ok) {
    assert.equal(revived.plan.status, 'active');
    assert.equal(revived.plan.cancelledAt, undefined);
  }
  const emptyTitle = editPlanSteps(basePlan(), { steps: [{ title: '   ' }] });
  assert.equal(emptyTitle.ok, false);
  const tooMany = editPlanSteps(basePlan(), { steps: Array.from({ length: 21 }, (_, i) => ({ title: `s${i}` })) });
  assert.equal(tooMany.ok, false);
});

test('reorderPlan 校验全量 id 排列并重算 current', () => {
  const ok = reorderPlan(basePlan(), ['s3', 's4', 's1', 's2'], 3);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(
      ok.plan.steps.map((s) => s.id),
      ['s3', 's4', 's1', 's2'],
    );
    assert.equal(ok.plan.steps[1]!.blockedReason, '等待审批');
    assert.equal(ok.plan.current, 0);
  }
  const bad = reorderPlan(basePlan(), ['s1', 's1', 's2', 's3'], 3);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.code, 'PLAN_ORDER_MISMATCH');
});

test('cancelPlan 保留已完成步骤、取消其余步骤且重复取消幂等；store 持久化保留 id/revision/status', () => {
  const res = cancelPlan(basePlan(), '优先级调整', 3, 5000);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.plan.completed, false);
  assert.equal(res.plan.status, 'cancelled');
  assert.equal(res.plan.cancelledAt, 5000);
  assert.equal(res.plan.steps[0]!.status, 'done');
  assert.equal(res.plan.steps[0]!.note, '接口已评审通过');
  assert.equal(res.plan.steps[1]!.status, 'cancelled');
  assert.match(res.plan.steps[1]!.note ?? '', /优先级调整/);

  const again = cancelPlan(res.plan, '重复点击');
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.plan.revision, res.plan.revision);

  const dir = mkdtempSync(join(tmpdir(), 'maharness-plan-store-'));
  try {
    const file = join(dir, 'plans.json');
    savePlans(file, new Map([['k1', res.plan]]));
    const loaded = loadPlans(file);
    const got = loaded.get('k1')!;
    assert.equal(got.status, 'cancelled');
    assert.equal(got.revision, 4);
    assert.equal(got.steps[1]!.status, 'cancelled');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧版无 id 无 revision 的 plans.json 自动补齐稳定 id 与 revision=0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maharness-plan-legacy-'));
  try {
    const file = join(dir, 'plans.json');
    savePlans(
      file,
      new Map([
        [
          'old',
          {
            objective: '旧计划',
            steps: [
              { title: 'A', status: 'done' },
              { title: 'B', status: 'pending' },
            ],
            current: 1,
            completed: false,
            createdAt: 1,
          },
        ],
      ]),
    );
    const got = loadPlans(file).get('old')!;
    assert.deepEqual(
      got.steps.map((s) => s.id),
      ['s1', 's2'],
    );
    assert.equal(got.revision, 0);
    assert.equal(got.status, 'active');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
