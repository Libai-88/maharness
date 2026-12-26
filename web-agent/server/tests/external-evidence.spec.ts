import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ToolEvidence } from '../../kernel/types';
import { collectExternalEvidence } from '../evidence/external-evidence';

function runEvidence(value: Record<string, unknown>): ToolEvidence {
  return { kind: 'custom', label: '外部代理 fake', value };
}

const baseRun = {
  type: 'external_agent_result',
  source: 'external_agent',
  agentId: 'fake',
  mode: 'write',
  ok: true,
  costStatus: 'unknown',
  durationMs: 12,
  answerSummary: 'done',
} as const;

describe('外部代理证据回流 RunEvidencePack', () => {
  test('写模式未知成本且变更待确认：标记来源、未知成本与 partial 缺口', () => {
    const outcome = collectExternalEvidence([
      {
        callId: 'call-1',
        name: 'run_external_agent',
        evidence: [
          runEvidence({
            ...baseRun,
            change: { changeId: 'c1', digest: 'digest-pending-1234567890', files: [{ path: 'a.txt' }, { path: 'b.txt' }], applyable: true },
          }),
        ],
      },
    ]);
    assert.equal(outcome.gap, true);
    assert.ok(outcome.refs.some((ref) => ref.kind === 'external_agent' && ref.label.includes('fake')));
    assert.ok(outcome.checks.some((check) => check.name === 'external_agent_changes' && check.status === 'partial'));
    assert.ok(outcome.risks.some((risk) => risk.code === 'EXTERNAL_AGENT_COST_UNKNOWN' && risk.tag === 'external_agent'));
    assert.ok(outcome.risks.some((risk) => risk.code === 'EXTERNAL_AGENT_CHANGES_PENDING' && risk.severity === 'medium'));
    assert.ok(outcome.unverified.some((text) => text.includes('成本未知')));
  });

  test('变更经 apply_external_changes 应用后不再标记待确认，并记录已应用证据', () => {
    const digest = 'digest-applied-1234567890';
    const outcome = collectExternalEvidence([
      {
        callId: 'call-1',
        name: 'run_external_agent',
        evidence: [
          runEvidence({
            ...baseRun,
            costStatus: 'reported',
            change: { changeId: 'c1', digest, files: [{ path: 'a.txt', status: 'modified' }], applyable: true },
          }),
        ],
      },
      {
        callId: 'call-2',
        name: 'apply_external_changes',
        evidence: [
          runEvidence({
            type: 'external_agent_apply',
            source: 'external_agent',
            changeId: 'c1',
            digest,
            files: ['a.txt'],
            ok: true,
          }),
        ],
      },
    ]);
    assert.equal(outcome.gap, false);
    assert.ok(outcome.checks.some((check) => check.name === 'external_agent_apply' && check.status === 'passed'));
    assert.ok(outcome.verified.some((text) => text.includes('外部代理变更已应用 1 个文件')));
    assert.ok(!outcome.risks.some((risk) => risk.code === 'EXTERNAL_AGENT_CHANGES_PENDING'));
    assert.ok(!outcome.risks.some((risk) => risk.code === 'EXTERNAL_AGENT_COST_UNKNOWN'));
  });

  test('只读外部代理只报告未知成本与来源引用，不制造变更缺口', () => {
    const outcome = collectExternalEvidence([
      {
        callId: 'call-3',
        name: 'run_external_agent',
        evidence: [runEvidence({ ...baseRun, mode: 'read', costStatus: 'unknown' })],
      },
    ]);
    assert.equal(outcome.gap, false);
    assert.equal(outcome.refs[0]?.kind, 'external_agent');
    assert.ok(outcome.risks.some((risk) => risk.code === 'EXTERNAL_AGENT_COST_UNKNOWN'));
  });
});
