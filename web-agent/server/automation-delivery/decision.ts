import type { RunEvidencePack } from '../../contracts/api';
import type { RunRecord } from '../../kernel/run';
import type { GoalClosure } from '../goals/closure';
import type { AutomationDeliveryProposal, AutomationDeliveryState } from './types';

const EVIDENCE_ATTENTION_CODES = new Set([
  'ARTIFACT_MISSING',
  'ARTIFACT_CHANGED',
  'ARTIFACT_DENIED',
  'MATERIAL_MISSING',
  'MATERIAL_CHANGED',
  'MATERIAL_DENIED',
  'DOCUMENT_REVISION_NONE',
  'DOCUMENT_REVISION_SKIPPED',
  'REFERENCE_MISMATCH',
  'REFERENCE_INCOMPLETE',
  'REFERENCE_UNVERIFIED',
  'EVIDENCE_PRUNED',
  'VERIFICATION_FAILED',
]);

export interface DeliveryDecision {
  state: AutomationDeliveryState;
  reason: string;
  decidedBy: 'rule' | 'model';
  proposal?: AutomationDeliveryProposal;
}

function completedDecision(policy: string, proposal?: AutomationDeliveryProposal): DeliveryDecision {
  if (policy === 'report') return { state: 'report', reason: '按策略每次汇报', decidedBy: 'rule', proposal };
  if (policy === 'conditional') {
    if (proposal?.intent === 'quiet') {
      return { state: 'quiet', reason: proposal.reason ?? '任务条件满足，静默完成', decidedBy: 'model', proposal };
    }
    if (proposal?.intent === 'report') {
      return { state: 'report', reason: proposal.reason ?? '任务建议汇报', decidedBy: 'model', proposal };
    }
    return { state: 'report', reason: '未收到有效投递提议，保守显示结果', decidedBy: 'rule' };
  }
  if (policy === 'inherit') return { state: 'report', reason: '按默认策略汇报结果', decidedBy: 'rule', proposal };
  return { state: 'report', reason: `未知投递策略（${policy}），保守汇报结果`, decidedBy: 'rule', proposal };
}

function goalAttention(
  goal: Pick<GoalClosure, 'status' | 'unmet' | 'plan'> | undefined,
  proposal?: AutomationDeliveryProposal,
): DeliveryDecision | undefined {
  if (!goal) return undefined;
  if (goal.plan && goal.status !== 'verified') {
    return {
      state: 'attention',
      reason: `目标计划尚未闭环：${goal.unmet[0] ?? `状态 ${goal.status}`}`,
      decidedBy: 'rule',
      proposal,
    };
  }
  if (goal.status === 'stale' || goal.status === 'blocked') {
    return { state: 'attention', reason: `目标闭环未通过：${goal.unmet[0] ?? `状态 ${goal.status}`}`, decidedBy: 'rule', proposal };
  }
  return undefined;
}

export function decideDelivery(
  run: RunRecord,
  policy: string,
  proposal?: AutomationDeliveryProposal,
  evidence?: Pick<RunEvidencePack, 'status' | 'openRisks'>,
  goal?: Pick<GoalClosure, 'status' | 'unmet' | 'plan'>,
): DeliveryDecision {
  const verification = run.verification as { status?: string } | undefined;
  if (run.problem?.code === 'EFFECT_OUTCOME_UNKNOWN') {
    return { state: 'attention', reason: run.problem.hint || '存在执行结果未知的操作，需要人工核对', decidedBy: 'rule', proposal };
  }
  if (run.status !== 'completed') {
    const fallback = run.status === 'interrupted' ? '服务中断，任务可由用户恢复' : '任务未正常完成';
    return { state: 'attention', reason: run.error ?? run.problem?.hint ?? fallback, decidedBy: 'rule', proposal };
  }
  if (verification?.status === 'failed') {
    return { state: 'attention', reason: '任务验收未通过', decidedBy: 'rule', proposal };
  }
  const alert = evidence?.openRisks.find((risk) => EVIDENCE_ATTENTION_CODES.has(risk.code));
  if (alert) {
    return { state: 'attention', reason: `交付证据需要关注：${alert.summary}`, decidedBy: 'rule', proposal };
  }
  if (evidence?.status === 'blocked') {
    return { state: 'attention', reason: '交付证据被阻断，需要人工核对', decidedBy: 'rule', proposal };
  }
  const goalAlert = goalAttention(goal, proposal);
  if (goalAlert) return goalAlert;
  return completedDecision(policy, proposal);
}
