import type { EvidenceCheck, EvidenceOpenRisk, EvidenceReference } from '../../contracts/api';
import type { ToolEvidence } from '../../kernel/types';
import type { RunArtifact } from '../run-store';
import { collectExternalEvidence } from './external-evidence';

export interface ModuleEvidenceCall {
  callId: string;
  name: string;
  evidence: ToolEvidence[];
}

export interface ModuleEvidenceResult {
  checks: EvidenceCheck[];
  risks: EvidenceOpenRisk[];
  verified: string[];
  unverified: string[];
  refs: EvidenceReference[];
  gap: boolean;
}

interface Outcome {
  checks: EvidenceCheck[];
  risks: EvidenceOpenRisk[];
  verified: string[];
  unverified: string[];
  refs: EvidenceReference[];
  gap: boolean;
}

interface PatchReport {
  applied: number;
  skipped: unknown[];
}

type ReferenceStatus = 'matched' | 'differences_found' | 'incomplete' | 'unverified';

interface ReferenceReport {
  status: ReferenceStatus;
  doi?: string;
  reasonCode?: string;
  differentFields: string[];
  unavailableFields: string[];
}

const emptyOutcome = (): Outcome => ({ checks: [], risks: [], verified: [], unverified: [], refs: [], gap: false });

const REFERENCE_LABELS: Record<ReferenceStatus, string> = {
  matched: '题录核验通过',
  differences_found: '题录核验发现差异',
  incomplete: '题录核验信息不全',
  unverified: '题录未核验',
};

const REASON_LABELS: Record<string, string> = {
  invalid_input: '输入无效',
  missing_doi: '缺少 DOI',
  invalid_doi: 'DOI 格式无效',
  doi_mismatch: '返回 DOI 不一致',
  not_found: '题录不存在',
  rate_limited: '服务限流',
  timeout: '请求超时',
  request_rejected: '请求被拒绝',
  service_unavailable: '服务不可用',
  invalid_response: '服务响应无效',
};

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function patchOf(value: unknown): PatchReport | undefined {
  const object = objectOf(value);
  if (!object || !Array.isArray(object.appliedBlockIds)) return undefined;
  return { applied: object.appliedBlockIds.length, skipped: Array.isArray(object.skipped) ? object.skipped : [] };
}

function patchReports(calls: ModuleEvidenceCall[], artifacts: RunArtifact[]): PatchReport[] {
  const byKey = new Map<string, PatchReport>();
  for (const artifact of artifacts) {
    const report = patchOf(artifact.metadata);
    if (report) byKey.set(`ref:${artifact.ref}`, report);
  }
  for (const call of calls) {
    if (call.name !== 'patch_document') continue;
    for (const [index, item] of call.evidence.entries()) {
      const report = patchOf(item.value);
      if (!report) continue;
      const key = item.ref ? `ref:${item.ref}` : `evidence:${call.callId}:${index}`;
      if (!byKey.has(key)) byKey.set(key, report);
      break;
    }
  }
  return [...byKey.values()];
}

function skippedReasons(skipped: unknown[]): string {
  const reasons = new Set<string>();
  for (const item of skipped) {
    const object = objectOf(item);
    const reason = typeof object?.reason === 'string' ? object.reason.trim() : '';
    if (reason) reasons.add(reason.slice(0, 40));
  }
  return [...reasons].slice(0, 2).join('；');
}

function documentOutcome(reports: PatchReport[]): Outcome {
  const outcome = emptyOutcome();
  if (!reports.length) return outcome;
  const applied = reports.reduce((sum, report) => sum + report.applied, 0);
  const skippedItems = reports.flatMap((report) => report.skipped);
  const skipped = skippedItems.length;
  if (applied === 0 && skipped === 0) return outcome;
  if (applied > 0 && skipped === 0) {
    outcome.checks.push({ name: 'document_revision', status: 'passed', required: true });
    outcome.verified.push(`文档修订已应用 ${applied} 处`);
    return outcome;
  }
  outcome.gap = true;
  const reasons = skippedReasons(skippedItems);
  const suffix = reasons ? `（${reasons}）` : '';
  if (applied > 0) {
    outcome.verified.push(`文档修订已应用 ${applied} 处`);
    outcome.checks.push({
      name: 'document_revision',
      status: 'partial',
      required: true,
      reason: `已应用 ${applied} 处，跳过 ${skipped} 项${suffix}`,
    });
    outcome.unverified.push(`文档修订跳过 ${skipped} 项`);
    outcome.risks.push({
      code: 'DOCUMENT_REVISION_SKIPPED',
      summary: `文档修订跳过 ${skipped} 项${suffix}`,
      severity: 'medium',
      tag: 'unknown',
    });
    return outcome;
  }
  const detail = reasons ? `：${reasons}` : '';
  outcome.checks.push({
    name: 'document_revision',
    status: 'failed',
    required: true,
    reason: `未应用任何修订（跳过 ${skipped} 项${detail}）`,
  });
  outcome.unverified.push(`文档修订未应用（跳过 ${skipped} 项）`);
  outcome.risks.push({
    code: 'DOCUMENT_REVISION_NONE',
    summary: `文档修订未应用任何修改（跳过 ${skipped} 项${detail}）`,
    severity: 'high',
    tag: 'unknown',
  });
  return outcome;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
}

function referenceReportOf(value: unknown): ReferenceReport | undefined {
  const object = objectOf(value);
  if (!object) return undefined;
  const status = object.status;
  if (status !== 'matched' && status !== 'differences_found' && status !== 'incomplete' && status !== 'unverified') return undefined;
  return {
    status,
    ...(typeof object.doi === 'string' ? { doi: object.doi } : {}),
    ...(typeof object.reasonCode === 'string' ? { reasonCode: object.reasonCode } : {}),
    differentFields: stringList(object.differentFields),
    unavailableFields: stringList(object.unavailableFields),
  };
}

function referenceReports(calls: ModuleEvidenceCall[]): ReferenceReport[] {
  const byKey = new Map<string, ReferenceReport>();
  for (const call of calls) {
    if (call.name !== 'verify_reference') continue;
    for (const [index, item] of call.evidence.entries()) {
      const report = referenceReportOf(item.value);
      if (!report) continue;
      const key = report.doi ? `doi:${report.doi.toLowerCase()}` : `call:${call.callId}:${index}`;
      byKey.set(key, report);
    }
  }
  return [...byKey.values()];
}

function reasonLabel(code: string): string {
  return REASON_LABELS[code] ?? code.slice(0, 40);
}

function referenceLabel(report: ReferenceReport): string {
  return `${REFERENCE_LABELS[report.status]}${report.doi ? ` ${report.doi}` : ''}`;
}

function referenceReason(counts: Record<ReferenceStatus, number>, fields: Set<string>, reasons: Set<string>): string {
  const parts: string[] = [];
  if (counts.matched) parts.push(`通过 ${counts.matched} 条`);
  if (counts.differences_found) {
    const detail = fields.size ? `（${[...fields].slice(0, 4).join('、')}）` : '';
    parts.push(`不一致 ${counts.differences_found} 条${detail}`);
  }
  if (counts.incomplete) parts.push(`信息不全 ${counts.incomplete} 条`);
  if (counts.unverified) {
    const detail = reasons.size ? `（${[...reasons].slice(0, 3).join('、')}）` : '';
    parts.push(`未核验 ${counts.unverified} 条${detail}`);
  }
  return parts.join('，');
}

function pushReferenceRisks(outcome: Outcome, counts: Record<ReferenceStatus, number>, fields: Set<string>, reasons: Set<string>): void {
  if (counts.differences_found) {
    const detail = fields.size ? `（${[...fields].slice(0, 4).join('、')}）` : '';
    outcome.unverified.push(`参考文献题录不一致 ${counts.differences_found} 条`);
    outcome.risks.push({
      code: 'REFERENCE_MISMATCH',
      summary: `参考文献题录不一致 ${counts.differences_found} 条${detail}`,
      severity: 'high',
      tag: 'unknown',
    });
  }
  if (counts.incomplete) {
    outcome.unverified.push(`参考文献核验信息不全 ${counts.incomplete} 条`);
    outcome.risks.push({
      code: 'REFERENCE_INCOMPLETE',
      summary: `参考文献核验信息不全 ${counts.incomplete} 条`,
      severity: 'medium',
      tag: 'unknown',
    });
  }
  if (counts.unverified) {
    const detail = reasons.size ? `（${[...reasons].slice(0, 3).join('、')}）` : '';
    outcome.unverified.push(`参考文献未核验 ${counts.unverified} 条`);
    outcome.risks.push({
      code: 'REFERENCE_UNVERIFIED',
      summary: `参考文献未核验 ${counts.unverified} 条${detail}`,
      severity: 'medium',
      tag: 'unknown',
    });
  }
}

function referenceOutcome(reports: ReferenceReport[]): Outcome {
  const outcome = emptyOutcome();
  if (!reports.length) return outcome;
  const counts: Record<ReferenceStatus, number> = { matched: 0, differences_found: 0, incomplete: 0, unverified: 0 };
  const fields = new Set<string>();
  const reasons = new Set<string>();
  for (const report of reports) {
    counts[report.status] += 1;
    for (const field of report.differentFields) fields.add(field);
    if (report.reasonCode) reasons.add(reasonLabel(report.reasonCode));
  }
  const clean = counts.matched === reports.length;
  const status = clean ? 'passed' : counts.matched > 0 && counts.differences_found === 0 ? 'partial' : 'failed';
  outcome.checks.push({
    name: 'reference_verification',
    status,
    required: true,
    ...(clean ? {} : { reason: referenceReason(counts, fields, reasons) }),
  });
  if (counts.matched) outcome.verified.push(`参考文献核验通过 ${counts.matched} 条`);
  if (!clean) {
    outcome.gap = true;
    pushReferenceRisks(outcome, counts, fields, reasons);
  }
  for (const [index, report] of reports.slice(0, 10).entries()) {
    const doi = report.doi;
    outcome.refs.push({
      id: `reference:${index + 1}`,
      kind: 'verification',
      label: referenceLabel(report),
      ...(doi ? { locator: `https://doi.org/${doi}` } : {}),
      freshness: 'fresh',
    });
  }
  return outcome;
}

export function collectModuleEvidence(input: { artifacts: RunArtifact[]; calls: ModuleEvidenceCall[] }): ModuleEvidenceResult {
  const document = documentOutcome(patchReports(input.calls, input.artifacts));
  const references = referenceOutcome(referenceReports(input.calls));
  const external = collectExternalEvidence(input.calls);
  return {
    checks: [...document.checks, ...references.checks, ...external.checks],
    risks: [...document.risks, ...references.risks, ...external.risks],
    verified: [...document.verified, ...references.verified, ...external.verified],
    unverified: [...document.unverified, ...references.unverified, ...external.unverified],
    refs: [...document.refs, ...references.refs, ...external.refs],
    gap: document.gap || references.gap || external.gap,
  };
}
