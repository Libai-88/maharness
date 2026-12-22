import { createHash } from 'node:crypto';
import type { EvidenceOpenRisk, RunEvidencePack } from '../../contracts/api';
import type { RunRecord } from '../../kernel/run';
import { buildContextSnapshot, type ContextSnapshot, type ContextStore } from '../context/fabric';
import { inspectMaterials, type MaterialInspection } from '../context/materials';
import { inspectArtifacts, type ArtifactFreshness } from '../evidence/artifact-freshness';
import { EvidenceService, type RunInspectionStates } from '../evidence/service';
import { currentPlan, type GoalPlanSnapshot } from '../host/adapters/goal-plan';
import { runTreeArtifacts } from '../run/tree';

export type GoalClosureStatus = 'verified' | 'partial' | 'blocked' | 'stale';

export interface GoalClosure {
  runId: string;
  objective: string;
  status: GoalClosureStatus;
  evidenceStatus: RunEvidencePack['status'];
  evidenceVersion: number;
  context: ContextSnapshot;
  plan?: GoalPlanSnapshot;
  unmet: string[];
  risks: EvidenceOpenRisk[];
  nextActions: string[];
  signature: string;
}

function planOpen(plan?: GoalPlanSnapshot): boolean {
  if (!plan) return false;
  return !plan.completed || plan.steps.some((step) => step.status !== 'done');
}

function matchesRef(needle: string, candidates: string[]): boolean {
  const target = needle.trim().replace(/\\/g, '/');
  if (!target) return false;
  return candidates.some((candidate) => {
    const value = candidate.replace(/\\/g, '/');
    return value === target || value.endsWith(`/${target}`) || value.includes(target);
  });
}

function matchesArtifact(needle: string, object: { locator: string; label: string }): boolean {
  const target = needle.trim().replace(/\\/g, '/');
  if (!target) return false;
  const locator = object.locator.replace(/\\/g, '/');
  const label = object.label.replace(/\\/g, '/');
  if (locator === target || locator.endsWith(`/${target}`) || label === target) return true;
  const pathLike = target.includes('/') || /\.[a-z0-9]{1,8}$/i.test(target);
  return !pathLike && label.includes(target);
}

function workItemIssues(plan: GoalPlanSnapshot | undefined, context: ContextSnapshot, evidence: RunEvidencePack): string[] {
  if (!plan?.workItems?.length) return [];
  const objectRefs = context.objects.flatMap((object) => [object.ref, object.locator, object.label]);
  const artifacts = context.objects.filter((object) => object.kind === 'artifact' || object.kind === 'material');
  const evidenceRefs = evidence.evidenceRefs.flatMap((ref) => [ref.id, ref.locator ?? '', ref.version ?? '']);
  const issues: string[] = [];
  for (const item of plan.workItems) {
    for (const expected of item.expectedArtifacts) {
      if (!artifacts.some((object) => matchesArtifact(expected, object))) {
        issues.push(`工作项「${item.objective}」缺少预期产物：${expected}`);
      }
    }
    for (const ref of item.evidenceRefs) {
      if (!matchesRef(ref, [...objectRefs, ...evidenceRefs])) issues.push(`工作项「${item.objective}」缺少证据引用：${ref}`);
    }
  }
  return issues;
}

function closureStatus(evidence: RunEvidencePack, context: ContextSnapshot, planIncomplete: boolean): GoalClosureStatus {
  if (evidence.status === 'blocked') return 'blocked';
  if (evidence.status === 'stale' || context.invalidated.length > 0) return 'stale';
  if (evidence.status === 'fresh' && !planIncomplete) return 'verified';
  return 'partial';
}

function unmetOf(
  run: RunRecord,
  evidence: RunEvidencePack,
  context: ContextSnapshot,
  plan: GoalPlanSnapshot | undefined,
  planIncomplete: boolean,
  planIssues: string[],
): string[] {
  const unmet: string[] = [];
  if (run.status !== 'completed') unmet.push(`运行尚未完成：${run.status}`);
  if (run.prunedAt) unmet.push('运行明细已清理，原始证据不可用');
  if (evidence.status === 'partial') unmet.push(...evidence.summary.unverified.slice(0, 4));
  if (evidence.status === 'blocked') {
    unmet.push(
      ...evidence.openRisks
        .filter((risk) => risk.severity === 'high')
        .map((risk) => risk.summary)
        .slice(0, 3),
    );
  }
  for (const item of context.invalidated) unmet.push(item.reason);
  if (plan && planIncomplete) {
    const pending = plan.steps.filter((step) => step.status !== 'done').length;
    if (!plan.completed || pending > 0) unmet.push(`计划未完成：${plan.objective}（剩余 ${pending} 步）`);
    unmet.push(...planIssues);
  }
  return [...new Set(unmet)].slice(0, 8);
}

function risksOf(evidence: RunEvidencePack, context: ContextSnapshot): EvidenceOpenRisk[] {
  const contextRisks: EvidenceOpenRisk[] = context.invalidated
    .filter((item) => !evidence.openRisks.some((risk) => risk.code === item.code && risk.summary === item.reason))
    .map((item) => ({
      code: item.code,
      summary: item.reason,
      severity: item.code === 'EVIDENCE_STALE' ? 'medium' : 'high',
      tag: item.code.startsWith('MATERIAL') ? 'material_mutation' : 'unknown',
    }));
  return [...evidence.openRisks, ...contextRisks].slice(0, 16);
}

function nextActionsOf(
  status: GoalClosureStatus,
  evidence: RunEvidencePack,
  context: ContextSnapshot,
  planIncomplete: boolean,
  planIssues: string[],
): string[] {
  const actions: string[] = [];
  if (status === 'blocked') actions.push('修复阻断原因后重新运行并生成验收记录');
  else if (status === 'stale') actions.push('恢复或重新生成已失效的产物/资料，然后重新生成证据包');
  else if (status === 'partial') {
    if (planIncomplete) {
      actions.push(planIssues.length ? '补齐计划工作项的预期产物与证据引用' : '完成计划剩余步骤并更新计划状态');
    }
    if (evidence.status === 'partial') actions.push('补齐机器验收或处理未验证项');
    if (!actions.length) actions.push('补齐未完成条件后重新验收');
  } else actions.push('目标证据闭环完成，可交付');
  if (context.invalidated.some((item) => item.code === 'MATERIAL_CHANGED' || item.code === 'MATERIAL_MISSING')) {
    actions.push('重新附加当前版本资料以刷新引用');
  }
  if (evidence.status === 'stale' || evidence.status === 'blocked') actions.push('核对交付证据包中的开放风险与验收检查');
  return [...new Set(actions)].slice(0, 4);
}

function planMarker(plan: GoalPlanSnapshot | undefined) {
  if (!plan) return null;
  return {
    objective: plan.objective,
    completed: plan.completed,
    current: plan.current,
    steps: plan.steps.map((step) => [step.title, step.status, step.note ?? null, step.blockedReason ?? null]),
    workItems: (plan.workItems ?? []).map((item) => [
      item.id,
      item.objective,
      item.dependsOn,
      item.expectedArtifacts,
      item.acceptance,
      item.evidenceRefs,
    ]),
  };
}

function signatureOf(
  run: RunRecord,
  status: GoalClosureStatus,
  evidence: RunEvidencePack,
  context: ContextSnapshot,
  plan: GoalPlanSnapshot | undefined,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'goal-closure-v2',
        run.id,
        run.status,
        status,
        evidence.status,
        evidence.sourceVersion,
        context.signature,
        planMarker(plan),
      ]),
    )
    .digest('hex');
}

function inspectRunStates(
  store: ContextStore,
  run: RunRecord,
  options: RunInspectionStates = {},
): { artifactState: ArtifactFreshness; materialState: MaterialInspection } {
  return {
    materialState: options.materialState ?? inspectMaterials(run),
    artifactState: options.artifactState ?? inspectArtifacts(run, runTreeArtifacts(store.runs, run.id, run.tenantId)),
  };
}

export function evaluateGoal(
  store: ContextStore,
  run: RunRecord,
  options: { evidence?: RunEvidencePack; context?: ContextSnapshot; plan?: GoalPlanSnapshot } & RunInspectionStates = {},
): GoalClosure {
  const { artifactState, materialState } = inspectRunStates(store, run, options);
  const evidence =
    options.evidence ??
    new EvidenceService(store.evidence, store.runs).forRun(run.tenantId, run, Date.now(), { artifactState, materialState });
  const context = options.context ?? buildContextSnapshot(store, run, { evidence, artifactState, materialState });
  const plan = options.plan ?? currentPlan(run.tenantId, run.sessionId);
  const planIssues = workItemIssues(plan, context, evidence);
  const planIncomplete = planOpen(plan) || planIssues.length > 0;
  const status = closureStatus(evidence, context, planIncomplete);
  return {
    runId: run.id,
    objective: run.objective,
    status,
    evidenceStatus: evidence.status,
    evidenceVersion: evidence.version,
    context,
    ...(plan ? { plan } : {}),
    unmet: unmetOf(run, evidence, context, plan, planIncomplete, planIssues),
    risks: risksOf(evidence, context),
    nextActions: nextActionsOf(status, evidence, context, planIncomplete, planIssues),
    signature: signatureOf(run, status, evidence, context, plan),
  };
}

export function evaluateRunGoal(store: ContextStore, run: RunRecord): { evidence: RunEvidencePack; goal: GoalClosure } {
  const { artifactState, materialState } = inspectRunStates(store, run);
  const evidence = new EvidenceService(store.evidence, store.runs).forRun(run.tenantId, run, Date.now(), {
    artifactState,
    materialState,
  });
  const goal = evaluateGoal(store, run, { evidence, artifactState, materialState });
  return { evidence, goal };
}
