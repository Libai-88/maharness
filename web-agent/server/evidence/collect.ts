import type {
  EvidenceCheck,
  EvidenceOpenRisk,
  EvidenceReference,
  EvidenceRiskAcceptance,
  EvidenceSkippedCheck,
  EvidenceStatus,
  RunEvidencePack,
} from '../../contracts/api';
import type { RunRecord } from '../../kernel/run';
import type { MaterialInspection } from '../context/materials';
import type { RunArtifact } from '../run-store';
import type { ArtifactFreshness } from './artifact-freshness';
import { collectModuleEvidence, type ModuleEvidenceCall } from './module-evidence';
import { classifyRisk, type RiskToolSignal } from './risk';

export interface RunEvidenceTool extends RiskToolSignal {
  id: string;
  status: string;
}

interface VerificationShape {
  status?: 'verified' | 'passed' | 'partial' | 'failed';
  type?: string;
  checks?: { ok: boolean; reason?: string }[];
}

interface BuildRunInput {
  id: string;
  version: number;
  generatedAt: number;
  sourceVersion: string;
  run: RunRecord;
  artifacts: RunArtifact[];
  tools: RunEvidenceTool[];
  acceptances: EvidenceRiskAcceptance[];
  sourceEvents: string[];
  toolEvidence: ModuleEvidenceCall[];
  artifactState: ArtifactFreshness;
  materialState: MaterialInspection;
}

type VerificationState = 'verified' | 'partial' | 'failed' | 'missing';

function parseVerification(value: unknown): { state: VerificationState; checks: { ok: boolean; reason?: string }[] } {
  if (!value || typeof value !== 'object') return { state: 'missing', checks: [] };
  const shape = value as VerificationShape;
  const checks = Array.isArray(shape.checks) ? shape.checks : [];
  if (shape.status === 'verified' || shape.status === 'passed' || shape.type === 'task_verified') return { state: 'verified', checks };
  if (shape.status === 'failed' || shape.type === 'task_failed') return { state: 'failed', checks };
  if (shape.status === 'partial' || shape.type === 'task_partial') return { state: 'partial', checks };
  return { state: 'missing', checks: [] };
}

function statusOf(run: RunRecord, state: ReturnType<typeof parseVerification>['state'], checks: { ok: boolean }[]): EvidenceStatus {
  if (run.prunedAt) return 'blocked';
  if (run.status === 'failed' || run.status === 'cancelled') return 'blocked';
  if (state === 'failed' || checks.some((check) => !check.ok)) return 'blocked';
  if (run.status !== 'completed') return 'partial';
  return state === 'verified' ? 'fresh' : 'partial';
}

function buildChecks(
  state: ReturnType<typeof parseVerification>['state'],
  failedChecks: { ok: boolean; reason?: string }[],
): EvidenceCheck[] {
  if (state === 'missing') return [{ name: 'task_verification', status: 'missing', required: true, reason: '缺少机器验收记录' }];
  const status = state === 'verified' ? 'passed' : state;
  const checks: EvidenceCheck[] = [{ name: 'task_verification', status, required: true }];
  failedChecks.forEach((item, index) => {
    if (!item.ok)
      checks.push({ name: `verification_check_${index + 1}`, status: 'failed', required: true, reason: item.reason ?? '验收项未通过' });
  });
  return checks;
}

function skippedChecksOf(run: RunRecord, state: ReturnType<typeof parseVerification>['state']): EvidenceSkippedCheck[] {
  const skipped: EvidenceSkippedCheck[] = [];
  if (state === 'missing') skipped.push({ name: 'task_verification', reason: '运行未提供机器验收' });
  if (state === 'partial') skipped.push({ name: 'task_verification', reason: '机器验收仅部分通过' });
  if (!['completed', 'failed', 'cancelled'].includes(run.status)) skipped.push({ name: 'final_verification', reason: '运行尚未结束' });
  return skipped;
}

function artifactCheck(artifactState: ArtifactFreshness): EvidenceCheck[] {
  if (!artifactState.refs.length) return [];
  if (artifactState.stale) {
    return [
      {
        name: 'artifact_integrity',
        status: 'failed',
        required: true,
        reason: artifactState.unverified.slice(0, 3).join('；') || '交付产物缺失或已变化',
      },
    ];
  }
  const status = artifactState.refs.every((ref) => ref.freshness === 'fresh') ? 'passed' : 'partial';
  return [{ name: 'artifact_integrity', status, required: false }];
}

function materialCheck(materialState: MaterialInspection): EvidenceCheck[] {
  if (!materialState.refs.length) return [];
  if (materialState.stale) {
    return [
      {
        name: 'material_integrity',
        status: 'failed',
        required: true,
        reason: materialState.unverified.slice(0, 3).join('；') || '资料引用缺失或已变化',
      },
    ];
  }
  const status = materialState.refs.every((ref) => ref.freshness === 'fresh') ? 'passed' : 'partial';
  return [{ name: 'material_integrity', status, required: false }];
}

function risksOf(run: RunRecord, tools: RunEvidenceTool[], state: ReturnType<typeof parseVerification>['state']): EvidenceOpenRisk[] {
  const risks: EvidenceOpenRisk[] = [];
  if (run.status === 'failed' || run.status === 'cancelled') {
    risks.push({ code: 'RUN_NOT_COMPLETED', summary: `运行以 ${run.status} 结束`, severity: 'high', tag: 'unknown' });
  }
  if (run.prunedAt) risks.push({ code: 'EVIDENCE_PRUNED', summary: '运行明细已按保留策略清理', severity: 'high', tag: 'unknown' });
  if (state === 'missing' || state === 'partial') {
    risks.push({
      code: 'VERIFICATION_GAP',
      summary: state === 'missing' ? '缺少机器验收记录' : '机器验收仅部分通过',
      severity: 'medium',
      tag: 'unknown',
    });
  }
  if (state === 'failed') {
    risks.push({ code: 'VERIFICATION_FAILED', summary: '机器验收未通过', severity: 'high', tag: 'unknown' });
  }
  tools.forEach((tool) => {
    if (tool.sideEffectOutcome === 'unknown') {
      risks.push({
        code: 'EFFECT_OUTCOME_UNKNOWN',
        summary: `工具 ${tool.name} 的副作用结果未知`,
        severity: 'high',
        tag: 'external_side_effect',
      });
    } else if (tool.status === 'failed') {
      risks.push({ code: 'TOOL_FAILED', summary: `工具 ${tool.name} 执行失败`, severity: 'medium', tag: 'unknown' });
    }
  });
  return risks.slice(0, 12);
}

function toolRefs(tools: RunEvidenceTool[]): EvidenceReference[] {
  return tools
    .filter((tool) => tool.status === 'failed' || tool.sideEffectOutcome === 'unknown')
    .slice(0, 20)
    .map((tool) => ({ id: `tool:${tool.id}`, kind: 'tool' as const, label: tool.name, freshness: 'fresh' as const }));
}

function summaryOf(
  run: RunRecord,
  artifacts: RunArtifact[],
  state: ReturnType<typeof parseVerification>['state'],
  failedChecks: { reason?: string }[],
) {
  const done = [`运行状态：${run.status}`, `产物 ${artifacts.length} 件`];
  const notDone = run.status === 'completed' ? [] : [`任务尚未完成（${run.status}）`];
  if (run.prunedAt) notDone.push('运行明细已清理，原始证据不可用');
  if (state === 'missing') notDone.push('缺少机器验收');
  const verified = state === 'verified' ? ['机器验收通过'] : [];
  const gaps = failedChecks.slice(0, 8).map((check) => check.reason ?? '验收项未通过');
  const unverified = [state === 'missing' ? '未提供机器验收' : state === 'partial' ? '机器验收部分通过' : '', ...gaps].filter(Boolean);
  if ((run.acceptance?.length ?? 0) > 0) verified.push(`验收条件 ${run.acceptance?.length} 条已登记`);
  return { done, notDone, verified, unverified };
}

function evidenceStatusFor(
  baseStatus: EvidenceStatus,
  artifactState: ArtifactFreshness,
  materialState: MaterialInspection,
  moduleEvidence: ReturnType<typeof collectModuleEvidence>,
): EvidenceStatus {
  if (baseStatus === 'blocked') return baseStatus;
  if (artifactState.stale || materialState.stale) return 'stale';
  if (baseStatus === 'fresh' && (moduleEvidence.gap || materialState.refs.some((ref) => ref.freshness !== 'fresh'))) {
    return 'partial';
  }
  return baseStatus;
}

function runReferences(
  run: RunRecord,
  verification: ReturnType<typeof parseVerification>,
  refs: EvidenceReference[],
  materialState: MaterialInspection,
  moduleEvidence: ReturnType<typeof collectModuleEvidence>,
  tools: RunEvidenceTool[],
): EvidenceReference[] {
  return [
    ...materialState.refs,
    ...refs,
    ...moduleEvidence.refs,
    ...toolRefs(tools),
    {
      id: `verification:${run.id}`,
      kind: 'verification',
      label: verification.state === 'missing' ? '缺少机器验收' : `机器验收：${verification.state}`,
      freshness: 'fresh',
    },
  ];
}

export function buildRunEvidence(input: BuildRunInput): RunEvidencePack {
  const { run, artifacts, tools, artifactState, materialState } = input;
  const verification = parseVerification(run.verification);
  const moduleEvidence = collectModuleEvidence({ artifacts, calls: input.toolEvidence });
  const baseStatus = statusOf(run, verification.state, verification.checks);
  const status = evidenceStatusFor(baseStatus, artifactState, materialState, moduleEvidence);
  const checks = [
    ...buildChecks(verification.state, verification.checks),
    ...materialCheck(materialState),
    ...moduleEvidence.checks,
    ...artifactCheck(artifactState),
  ];
  const refs = artifactState.refs;
  const evidenceRefs = runReferences(run, verification, refs, materialState, moduleEvidence, tools);
  const summary = summaryOf(run, artifacts, verification.state, verification.checks);
  summary.verified.unshift(...moduleEvidence.verified);
  summary.unverified.unshift(...materialState.unverified, ...artifactState.unverified, ...moduleEvidence.unverified);
  return {
    id: input.id,
    version: input.version,
    runId: run.id,
    generatedAt: input.generatedAt,
    status,
    displayTier: 'summary',
    sourceVersion: input.sourceVersion,
    summary,
    artifacts: refs,
    checks,
    skippedChecks: skippedChecksOf(run, verification.state),
    openRisks: [...materialState.risks, ...artifactState.risks, ...moduleEvidence.risks, ...risksOf(run, tools, verification.state)].slice(
      0,
      16,
    ),
    riskAcceptances: input.acceptances,
    riskHint: classifyRisk({
      kind: 'run',
      tools,
      artifactKinds: artifacts.map((artifact) => artifact.kind),
    }),
    sourceEvents: input.sourceEvents.slice(0, 50),
    evidenceRefs,
  };
}
