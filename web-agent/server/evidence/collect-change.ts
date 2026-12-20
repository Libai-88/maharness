import type {
  EvidenceCheck,
  EvidenceOpenRisk,
  EvidenceReference,
  EvidenceRiskAcceptance,
  EvidenceSkippedCheck,
  EvidenceStatus,
  RunEvidencePack,
} from '../../contracts/api';
import type { FrameworkChange } from '../framework-changes';
import { classifyRisk } from './risk';

interface BuildChangeInput {
  id: string;
  version: number;
  generatedAt: number;
  sourceVersion: string;
  change: FrameworkChange;
  acceptances: EvidenceRiskAcceptance[];
}

function digestMatches(change: FrameworkChange): boolean {
  return Boolean(change.review && change.validation && change.review.digest === change.validation.digest);
}

function statusOf(change: FrameworkChange): EvidenceStatus {
  if (!change.review || !change.validation) return 'partial';
  if (!change.validation.ok) return 'blocked';
  return digestMatches(change) ? 'fresh' : 'stale';
}

function checksOf(change: FrameworkChange): EvidenceCheck[] {
  const checks: EvidenceCheck[] = [];
  checks.push(
    change.review
      ? { name: 'diff_review', status: 'passed', required: true }
      : { name: 'diff_review', status: 'missing', required: true, reason: '尚未生成隔离副本审阅' },
  );
  if (!change.validation) {
    checks.push({ name: 'framework_validation', status: 'missing', required: true, reason: '尚未运行验证命令' });
    return checks;
  }
  const mismatch = !digestMatches(change);
  checks.push({
    name: 'framework_validation',
    status: change.validation.ok ? 'passed' : 'failed',
    required: true,
    reason: mismatch ? '验证结果对应旧的审阅版本' : undefined,
  });
  change.validation.commands.slice(0, 12).forEach((command, index) => {
    checks.push({
      name: `command_${index + 1}`,
      status: command.ok ? 'passed' : 'failed',
      required: false,
      reason: command.ok ? undefined : command.command,
    });
  });
  return checks;
}

function skippedOf(change: FrameworkChange): EvidenceSkippedCheck[] {
  const skipped: EvidenceSkippedCheck[] = [];
  if (!change.review) skipped.push({ name: 'diff_review', reason: '尚未生成审阅' });
  if (!change.validation) skipped.push({ name: 'framework_validation', reason: '尚未运行验证命令' });
  return skipped;
}

function openRisksOf(change: FrameworkChange): EvidenceOpenRisk[] {
  const risks: EvidenceOpenRisk[] = [];
  if (change.validation && !change.validation.ok) {
    risks.push({ code: 'VALIDATION_FAILED', summary: '框架修改验证命令未通过', severity: 'high', tag: 'unknown' });
  }
  if (!change.review || !change.validation) {
    risks.push({ code: 'EVIDENCE_INCOMPLETE', summary: '缺少审阅或验证证据', severity: 'medium', tag: 'unknown' });
  }
  if (change.review && change.validation && !digestMatches(change)) {
    risks.push({ code: 'EVIDENCE_STALE', summary: '验证结果早于当前审阅摘要', severity: 'high', tag: 'unknown' });
  }
  return risks;
}

function refsOf(change: FrameworkChange): EvidenceReference[] {
  const refs: EvidenceReference[] = [];
  if (change.review) {
    refs.push({
      id: `diff:${change.id}`,
      kind: 'diff',
      label: '隔离副本 diff',
      locator: `framework://${change.id}/diff`,
      version: change.review.digest.slice(0, 12),
      hash: change.review.digest,
      freshness: digestMatches(change) ? 'fresh' : 'stale',
    });
  }
  change.review?.files.slice(0, 30).forEach((file) => {
    refs.push({ id: `file:${file.path}`, kind: 'diff', label: file.path, hash: file.hash ?? undefined, freshness: 'fresh' });
  });
  if (change.validation) {
    refs.push({
      id: `validation:${change.id}`,
      kind: 'verification',
      label: change.validation.ok ? '验证命令通过' : '验证命令失败',
      version: change.validation.digest.slice(0, 12),
      freshness: digestMatches(change) ? 'fresh' : 'stale',
    });
  }
  return refs;
}

function summaryOf(change: FrameworkChange, status: EvidenceStatus, files: number, lines: number) {
  const done = [`修改状态：${change.state}`, `变更文件 ${files} 个`, `diff ${lines} 行`];
  const notDone = status === 'partial' ? ['审阅或验证证据尚未齐备'] : [];
  const verified = change.validation?.ok && digestMatches(change) ? ['验证命令通过且与当前审阅摘要一致'] : [];
  const unverified =
    status === 'blocked' ? ['验证命令未通过'] : status === 'stale' ? ['验证结果已过期'] : status === 'partial' ? ['缺少审阅或验证'] : [];
  return { done, notDone, verified, unverified };
}

export function buildChangeEvidence(input: BuildChangeInput): RunEvidencePack {
  const { change } = input;
  const status = statusOf(change);
  const diffText = change.review?.diff ?? '';
  const lines = diffText ? diffText.split('\n').length : 0;
  const files = change.review?.files ?? [];
  const riskHint = classifyRisk({ kind: 'change', tools: [], files, diffText });
  return {
    id: input.id,
    version: input.version,
    changeId: change.id,
    generatedAt: input.generatedAt,
    status,
    displayTier: 'full_pack',
    sourceVersion: input.sourceVersion,
    summary: summaryOf(change, status, files.length, lines),
    artifacts: refsOf(change),
    checks: checksOf(change),
    skippedChecks: skippedOf(change),
    openRisks: openRisksOf(change),
    riskAcceptances: input.acceptances,
    riskHint,
    sourceEvents: change.review ? [`framework:${change.id}:review:${change.review.digest}`] : [`framework:${change.id}:${change.state}`],
    evidenceRefs: refsOf(change),
  };
}
