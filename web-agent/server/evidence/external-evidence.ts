import type { EvidenceCheck, EvidenceOpenRisk, EvidenceReference } from '../../contracts/api';
import type { ModuleEvidenceCall } from './module-evidence';

export interface ExternalEvidenceResult {
  checks: EvidenceCheck[];
  risks: EvidenceOpenRisk[];
  verified: string[];
  unverified: string[];
  refs: EvidenceReference[];
  gap: boolean;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function typedExternalValue(value: unknown, type: string): Record<string, unknown> | undefined {
  const object = objectOf(value);
  if (!object || object.type !== type || object.source !== 'external_agent') return undefined;
  return object;
}

function externalFileCount(change: Record<string, unknown>): number {
  return Array.isArray(change.files) ? change.files.length : 0;
}

function shortDigest(value: unknown): string {
  return typeof value === 'string' && value ? value.slice(0, 8) : 'unknown';
}

function collectApplies(calls: ModuleEvidenceCall[], outcome: ExternalEvidenceResult): Set<string> {
  const applied = new Set<string>();
  for (const call of calls) {
    if (call.name !== 'apply_external_changes') continue;
    for (const item of call.evidence) {
      const value = typedExternalValue(item.value, 'external_agent_apply');
      if (!value || typeof value.digest !== 'string') continue;
      applied.add(value.digest);
      const count = Array.isArray(value.files) ? value.files.length : 0;
      outcome.checks.push({ name: 'external_agent_apply', status: 'passed', required: false });
      outcome.verified.push(`外部代理变更已应用 ${count} 个文件（diff ${shortDigest(value.digest)}）`);
      outcome.refs.push({
        id: `external-change:${shortDigest(value.digest)}`,
        kind: 'external_agent',
        label: `外部代理变更（${count} 个文件）`,
        hash: value.digest,
        freshness: 'fresh',
      });
    }
  }
  return applied;
}

function recordCost(outcome: ExternalEvidenceResult, agentId: string, costStatus: unknown): void {
  if (costStatus !== 'unknown') return;
  outcome.unverified.push(`外部代理 ${agentId} 成本未知`);
  outcome.risks.push({
    code: 'EXTERNAL_AGENT_COST_UNKNOWN',
    summary: `外部代理 ${agentId} 未报告成本（unknown）`,
    severity: 'medium',
    tag: 'external_agent',
  });
}

function recordPendingChange(outcome: ExternalEvidenceResult, change: Record<string, unknown>, applied: Set<string>): void {
  if (typeof change.digest === 'string' && applied.has(change.digest)) return;
  const count = externalFileCount(change);
  const reason = `外部代理变更待确认应用（${count} 个文件，diff ${shortDigest(change.digest)}）`;
  outcome.gap = true;
  outcome.checks.push({ name: 'external_agent_changes', status: 'partial', required: true, reason });
  outcome.unverified.push(`外部代理变更待确认应用（${count} 个文件）`);
  outcome.risks.push({ code: 'EXTERNAL_AGENT_CHANGES_PENDING', summary: reason, severity: 'medium', tag: 'external_agent' });
}

function recordRun(
  call: ModuleEvidenceCall,
  item: ModuleEvidenceCall['evidence'][number],
  outcome: ExternalEvidenceResult,
  applied: Set<string>,
): void {
  const value = typedExternalValue(item.value, 'external_agent_result');
  if (!value) return;
  const agentId = typeof value.agentId === 'string' ? value.agentId : 'external';
  const mode = typeof value.mode === 'string' ? value.mode : 'read';
  const change = objectOf(value.change);
  const suffix = change ? `，${externalFileCount(change)} 个文件` : '';
  outcome.refs.push({
    id: `external:${call.callId}:${agentId}`,
    kind: 'external_agent',
    label: `外部代理 ${agentId}（${mode}${suffix}）`,
    ...(typeof change?.digest === 'string' ? { hash: change.digest } : {}),
    freshness: 'fresh',
  });
  recordCost(outcome, agentId, value.costStatus);
  if (change) recordPendingChange(outcome, change, applied);
}

/** 外部代理回流的证据：只保留来源标记、摘要与 diff 指纹，未知成本与待确认变更进入风险。 */
export function collectExternalEvidence(calls: ModuleEvidenceCall[]): ExternalEvidenceResult {
  const outcome: ExternalEvidenceResult = { checks: [], risks: [], verified: [], unverified: [], refs: [], gap: false };
  const applied = collectApplies(calls, outcome);
  for (const call of calls) {
    if (call.name !== 'run_external_agent') continue;
    for (const item of call.evidence) recordRun(call, item, outcome, applied);
  }
  return outcome;
}
