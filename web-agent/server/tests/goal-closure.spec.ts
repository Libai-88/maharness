import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RunRecord } from '../../kernel/run';
import type { GoalPlanSnapshot } from '../host/adapters/goal-plan';
import { Store } from '../db';
import { decideDelivery } from '../automation-delivery/decision';
import { evaluateGoal, evaluateRunGoal } from '../goals/closure';

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* Windows 延迟释放 */
    }
  }
});

const donePlan: GoalPlanSnapshot = {
  objective: '交付报告',
  steps: [{ title: '完成报告', status: 'done' }],
  current: 0,
  completed: true,
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-goal-'));
  roots.push(root);
  const store = new Store(':memory:');
  const session = store.createSession('fixture-model', 'fixture', 'default');
  const run: RunRecord = {
    id: `run-${randomUUID()}`,
    sessionId: session.id,
    tenantId: 'default',
    rootId: 'root',
    depth: 0,
    objective: '交付可验收结果',
    providerId: 'fixture',
    model: 'fixture-model',
    status: 'running',
    createdAt: 1_000,
    updatedAt: 2_000,
    cost: 0,
    tokensIn: 0,
    tokensOut: 0,
    authorization: { workspace: root, profile: 'standard', readOnly: false, revision: 0 },
  };
  return { store, root, run };
}

function addArtifact(store: Store, run: RunRecord, ref: string, content: string): void {
  const file = join(run.authorization.workspace, ref);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  const version = createHash('sha256').update(content).digest('hex');
  const callId = `call-${randomUUID()}`;
  store.runs.startTool(run.id, callId, 'write_file', JSON.stringify({ path: ref }));
  store.runs.finishTool(run.id, callId, {
    ok: true,
    evidence: [{ artifact: true, kind: 'file', label: ref, ref, value: { version } }],
  });
}

function complete(store: Store, run: RunRecord): RunRecord {
  store.runs.update(run, {
    status: 'completed',
    verification: { status: 'verified', objective: run.objective, checks: [{ ok: true }], evidence: [] },
  });
  return store.runs.get(run.id, run.tenantId)!;
}

describe('Goal 闭环评估', () => {
  test('证据新鲜且计划完成时目标为 verified，计划未完成降为 partial', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    const completed = complete(f.store, f.run);
    const verified = evaluateGoal(f.store, completed, { plan: donePlan });
    assert.equal(verified.status, 'verified');
    assert.equal(verified.evidenceStatus, 'fresh');
    assert.equal(verified.context.fresh, true);
    assert.deepEqual(verified.unmet, []);
    assert.ok(verified.nextActions.includes('目标证据闭环完成，可交付'));
    assert.equal(evaluateGoal(f.store, completed, { plan: donePlan }).signature, verified.signature);

    const open = evaluateGoal(f.store, completed, {
      plan: { ...donePlan, completed: false, steps: [{ title: '完成报告', status: 'in_progress' }] },
    });
    assert.equal(open.status, 'partial');
    assert.ok(open.unmet.some((line) => line.includes('计划未完成')));
    assert.ok(open.nextActions.some((line) => line.includes('完成计划剩余步骤')));
  });

  test('统一评估一次返回证据包与目标闭环，共享资料与产物校验结果', () => {
    const f = fixture();
    const input = join(f.root, 'input.txt');
    writeFileSync(input, 'v1');
    const material = f.store.materials.register('default', f.root, 'input.txt', f.root);
    const run = { ...f.run, materials: [material] };
    f.store.runs.create(run);
    addArtifact(f.store, run, 'outputs/report.md', 'report');
    const completed = complete(f.store, run);
    const fresh = evaluateRunGoal(f.store, completed);
    assert.equal(fresh.evidence.status, 'fresh');
    assert.equal(fresh.goal.status, 'verified');
    assert.equal(fresh.goal.evidenceVersion, fresh.evidence.version);

    writeFileSync(input, 'v2');
    const stale = evaluateRunGoal(f.store, completed);
    assert.equal(stale.evidence.status, 'stale');
    assert.equal(stale.goal.status, 'stale');
    assert.ok(stale.evidence.openRisks.some((risk) => risk.code === 'MATERIAL_CHANGED'));
    assert.ok(stale.goal.context.invalidated.some((item) => item.code === 'MATERIAL_CHANGED'));
  });

  test('产物缺失或资料变化使目标失效并给出恢复动作', () => {
    const f = fixture();
    const input = join(f.root, 'input.txt');
    writeFileSync(input, 'v1');
    const material = f.store.materials.register('default', f.root, 'input.txt', f.root);
    const run = { ...f.run, materials: [material] };
    f.store.runs.create(run);
    addArtifact(f.store, run, 'outputs/report.md', 'report');
    const completed = complete(f.store, run);
    assert.equal(evaluateGoal(f.store, completed, { plan: donePlan }).status, 'verified');

    rmSync(join(f.root, 'outputs/report.md'));
    const artifactStale = evaluateGoal(f.store, completed, { plan: donePlan });
    assert.equal(artifactStale.status, 'stale');
    assert.ok(artifactStale.context.invalidated.some((item) => item.code === 'ARTIFACT_MISSING'));
    assert.ok(artifactStale.risks.some((risk) => risk.code === 'ARTIFACT_MISSING'));
    assert.ok(artifactStale.nextActions.some((line) => line.includes('恢复或重新生成已失效的产物/资料')));
    assert.ok(artifactStale.nextActions.some((line) => line.includes('核对交付证据包')));

    const f2 = fixture();
    const input2 = join(f2.root, 'input.txt');
    writeFileSync(input2, 'v1');
    const material2 = f2.store.materials.register('default', f2.root, 'input.txt', f2.root);
    const run2 = { ...f2.run, materials: [material2] };
    f2.store.runs.create(run2);
    const completed2 = complete(f2.store, run2);
    assert.equal(evaluateGoal(f2.store, completed2, { plan: donePlan }).status, 'verified');
    writeFileSync(input2, 'v2');
    const materialStale = evaluateGoal(f2.store, completed2, { plan: donePlan });
    assert.equal(materialStale.status, 'stale');
    assert.ok(materialStale.context.invalidated.some((item) => item.code === 'MATERIAL_CHANGED'));
    assert.ok(materialStale.risks.some((risk) => risk.code === 'MATERIAL_CHANGED'));
    assert.ok(materialStale.nextActions.includes('重新附加当前版本资料以刷新引用'));
  });

  test('计划工作项的预期产物与证据引用纳入目标闭环，并影响投递判定', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    addArtifact(f.store, f.run, 'outputs/report.md', 'report');
    const completed = complete(f.store, f.run);
    const plan: GoalPlanSnapshot = {
      ...donePlan,
      workItems: [
        {
          id: 'report',
          objective: '产出报告',
          dependsOn: [],
          expectedArtifacts: ['outputs/report.md'],
          acceptance: ['报告存在'],
          evidenceRefs: [`verification:${completed.id}`],
        },
      ],
    };
    const verified = evaluateGoal(f.store, completed, { plan });
    assert.equal(verified.status, 'verified');

    const missing = evaluateGoal(f.store, completed, {
      plan: {
        ...plan,
        workItems: [{ ...plan.workItems![0]!, expectedArtifacts: ['outputs/missing.md'] }],
      },
    });
    assert.equal(missing.status, 'partial');
    assert.ok(missing.unmet.some((line) => line.includes('缺少预期产物')));
    assert.ok(missing.nextActions.includes('补齐计划工作项的预期产物与证据引用'));

    const blocked = decideDelivery(
      completed,
      'conditional',
      { intent: 'quiet', reason: '任务完成' },
      { status: 'fresh', openRisks: [] },
      missing,
    );
    assert.equal(blocked.state, 'attention');
    assert.match(blocked.reason, /目标计划尚未闭环/);

    const quiet = decideDelivery(
      completed,
      'conditional',
      { intent: 'quiet', reason: '任务完成' },
      { status: 'fresh', openRisks: [] },
      verified,
    );
    assert.equal(quiet.state, 'quiet');
  });

  test('计划目标、步骤说明与工作项要求变化会改变目标闭环签名', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    addArtifact(f.store, f.run, 'outputs/report.md', 'report');
    const completed = complete(f.store, f.run);
    const base: GoalPlanSnapshot = {
      ...donePlan,
      workItems: [
        {
          id: 'report',
          objective: '产出报告',
          dependsOn: [],
          expectedArtifacts: ['outputs/report.md'],
          acceptance: ['报告存在'],
          evidenceRefs: [`verification:${completed.id}`],
        },
      ],
    };
    const first = evaluateGoal(f.store, completed, { plan: base });
    assert.equal(first.status, 'verified');
    const acceptance = evaluateGoal(f.store, completed, {
      plan: { ...base, workItems: [{ ...base.workItems![0]!, acceptance: ['报告可读'] }] },
    });
    const stepNote = evaluateGoal(f.store, completed, {
      plan: { ...base, steps: [{ title: '完成报告', status: 'done', note: '补充说明' }] },
    });
    const objective = evaluateGoal(f.store, completed, { plan: { ...base, objective: '交付新报告' } });
    assert.equal(acceptance.status, 'verified');
    assert.equal(stepNote.status, 'verified');
    assert.equal(objective.status, 'verified');
    assert.notEqual(acceptance.signature, first.signature);
    assert.notEqual(stepNote.signature, first.signature);
    assert.notEqual(objective.signature, first.signature);
  });

  test('工作项预期产物匹配不会把相似文件名误判为已产出', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    addArtifact(f.store, f.run, 'outputs/report.md.bak', 'backup');
    const completed = complete(f.store, f.run);
    const workItem = {
      id: 'report',
      objective: '产出报告',
      dependsOn: [],
      expectedArtifacts: ['outputs/report.md'],
      acceptance: ['报告存在'],
      evidenceRefs: [`verification:${completed.id}`],
    };
    const plan: GoalPlanSnapshot = { ...donePlan, workItems: [workItem] };
    const missing = evaluateGoal(f.store, completed, { plan });
    assert.equal(missing.status, 'partial');
    assert.ok(missing.unmet.some((line) => line.includes('缺少预期产物')));

    addArtifact(f.store, completed, 'outputs/report.md', 'report');
    const matched = evaluateGoal(f.store, completed, {
      plan: { ...plan, workItems: [{ ...workItem, expectedArtifacts: ['report.md'] }] },
    });
    assert.equal(matched.status, 'verified');
  });

  test('验收失败时目标为 blocked', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    f.store.runs.update(f.run, {
      status: 'completed',
      verification: { status: 'failed', objective: f.run.objective, checks: [{ ok: false, reason: '验收未通过' }], evidence: [] },
    });
    const run = f.store.runs.get(f.run.id, 'default')!;
    const closure = evaluateGoal(f.store, run, { plan: donePlan });
    assert.equal(closure.status, 'blocked');
    assert.equal(closure.evidenceStatus, 'blocked');
    assert.ok(closure.nextActions.some((line) => line.includes('修复阻断原因')));
  });
});
