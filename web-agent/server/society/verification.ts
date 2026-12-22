import type { RunRecord } from '../../kernel/run';
import type { ContextStore } from '../context/fabric';
import { ExperienceError } from '../experience-error';
import { evaluateGoal, type GoalClosure } from '../goals/closure';
import { descendantRuns } from '../run/tree';

export interface SocietyVerification {
  verified: boolean;
  goal: GoalClosure;
  reasons: string[];
}

export interface EvolutionVerificationSnapshot {
  status: 'verified' | 'review-only';
  runId?: string;
  signature?: string;
  checkedAt: number;
  evidenceRefs: string[];
}

export function verifyRunForSociety(store: ContextStore, run: RunRecord): SocietyVerification {
  const goal = evaluateGoal(store, run);
  const reasons = goal.status === 'verified' ? [] : [`目标闭环状态为 ${goal.status}`, ...goal.unmet.slice(0, 3)];
  const highRisks = goal.risks.filter((risk) => risk.severity === 'high');
  if (highRisks.length) reasons.push(`存在高风险：${highRisks[0]?.summary ?? '未关闭风险'}`);
  for (const child of descendantRuns(store.runs, run.id, run.tenantId)) {
    if (child.status !== 'completed') reasons.push(`子任务未完成：${child.id}（${child.status}）`);
  }
  return { verified: reasons.length === 0, goal, reasons };
}

export function assertRegressionPass(store: ContextStore, run: RunRecord, verification: string | undefined): void {
  if (run.status !== 'completed') {
    throw new ExperienceError(409, 'REGRESSION_PASS_REQUIRES_COMPLETED_RUN', '只有已完成运行可以登记为回归通过');
  }
  if (verification === 'failed' || verification === 'partial') {
    throw new ExperienceError(409, 'REGRESSION_PASS_CONFLICTS_WITH_VERIFICATION', '运行验收未通过，不能登记为回归通过');
  }
  const result = verifyRunForSociety(store, run);
  if (!result.verified) {
    throw new ExperienceError(
      409,
      'REGRESSION_PASS_CONFLICTS_WITH_GOAL_CLOSURE',
      `回归运行未通过目标闭环校验：${result.reasons.join('；')}`,
    );
  }
}

export function evolutionVerification(
  store: ContextStore,
  regression: { verificationRunId?: string; tenantId: string; evidenceRefs: string[] } | undefined,
  fallbackRefs: string[],
  now = Date.now(),
): EvolutionVerificationSnapshot {
  if (!regression) {
    return { status: 'review-only', checkedAt: now, evidenceRefs: fallbackRefs.slice(0, 12) };
  }
  const runId = regression.verificationRunId;
  if (!runId) throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', '回归案例缺少验证运行，不能提交自进化提案');
  const run = store.runs.get(runId, regression.tenantId);
  if (!run) throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', '回归验证运行不存在或不属于当前租户');
  const result = verifyRunForSociety(store, run);
  if (!result.verified) {
    throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', `回归验证已失效，不能提交自进化提案：${result.reasons.join('；')}`);
  }
  return {
    status: 'verified',
    runId: run.id,
    signature: result.goal.signature,
    checkedAt: now,
    evidenceRefs: regression.evidenceRefs.slice(0, 12),
  };
}

function proposalVerificationOf(evidenceJson: string | undefined): Record<string, unknown> | undefined {
  if (!evidenceJson) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(evidenceJson);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const verification = (parsed as Record<string, unknown>).verification;
  if (!verification || typeof verification !== 'object' || Array.isArray(verification)) return undefined;
  return verification as Record<string, unknown>;
}

export function assertProposalVerification(store: ContextStore, tenantId: string, evidenceJson: string | undefined): void {
  const shape = proposalVerificationOf(evidenceJson);
  if (shape?.status !== 'verified') return;
  const runId = typeof shape.runId === 'string' ? shape.runId.trim() : '';
  if (!runId) throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', '提案缺少验证运行引用');
  const run = store.runs.get(runId, tenantId);
  if (!run) throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', '提案验证运行不存在或不属于当前租户');
  const result = verifyRunForSociety(store, run);
  if (!result.verified) {
    throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', `提案验证已失效：${result.reasons.join('；')}`);
  }
  const signature = typeof shape.signature === 'string' ? shape.signature : '';
  if (signature && signature !== result.goal.signature) {
    throw new ExperienceError(409, 'EVOLUTION_VERIFICATION_STALE', '提案验证签名与当前运行不一致');
  }
}
