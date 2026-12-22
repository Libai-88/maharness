import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FrameworkChange } from '../framework-changes';
import type { RunRecord } from '../../kernel/run';
import { Store } from '../db';
import { classifyRisk } from '../evidence/risk';
import { EvidenceService } from '../evidence/service';
import { runTreeArtifacts } from '../run/tree';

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

function fixture(overrides: Partial<RunRecord> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mh-evidence-'));
  roots.push(root);
  const store = new Store(':memory:');
  const session = store.createSession('fixture-model', 'fixture', 'default');
  const run: RunRecord = {
    id: `run-${Math.random().toString(16).slice(2)}`,
    sessionId: session.id,
    tenantId: 'default',
    rootId: 'root',
    depth: 0,
    objective: 'secret prompt should stay out of evidence',
    providerId: 'fixture',
    model: 'fixture-model',
    status: 'running',
    createdAt: 1_000,
    updatedAt: 2_000,
    cost: 0,
    tokensIn: 10,
    tokensOut: 5,
    authorization: { workspace: root, profile: 'standard', readOnly: false, revision: 0 },
    ...overrides,
  };
  store.runs.create(run);
  return { store, run, evidence: new EvidenceService(store.evidence, store.runs) };
}

function finish(store: Store, run: RunRecord, patch: Partial<RunRecord>) {
  store.runs.update(run, patch);
  return run;
}

function changeFixture(overrides: Partial<FrameworkChange> = {}): FrameworkChange {
  const digest = 'digest-current';
  return {
    id: 'change-1',
    tenantId: 'default',
    workspace: '/tmp/ws',
    source: 'test',
    createdAt: 10,
    state: 'review',
    baseline: [{ path: 'server/foo.ts', hash: 'old' }],
    review: {
      digest,
      files: [{ path: 'server/foo.ts', hash: 'new' }],
      diff: '@@ -1 +1 @@\n-old\n+new',
    },
    validation: { ok: true, digest, commands: [{ command: 'npm test', ok: true, output: 'ok' }] },
    ...overrides,
  };
}

describe('交付证据包与风险画像', () => {
  test('完成且机器验收通过得到 fresh，证据只含引用不含原始 prompt', () => {
    const f = fixture();
    addArtifact(f.store, f.run.id);
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: 'secret prompt should stay out of evidence', checks: [{ ok: true }], evidence: [] },
    });
    const pack = f.evidence.forRun('default', f.run);
    assert.equal(pack.status, 'fresh');
    assert.equal(pack.version, 1);
    assert.equal(pack.artifacts.length, 1);
    assert.equal(pack.displayTier, 'summary');
    assert.ok(!JSON.stringify(pack).includes('secret prompt'));
  });

  test('交付产物缺失或被修改后证据包降为 stale 并生成新版本', () => {
    const f = fixture();
    const version = writeArtifact(f.run, 'outputs/report.md', 'original');
    addToolCall(f.store, f.run.id, 'call-artifact', 'write_file', {
      ok: true,
      evidence: [{ artifact: true, kind: 'file', label: '报告', ref: 'outputs/report.md', value: { version } }],
    });
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const fresh = f.evidence.forRun('default', f.run);
    assert.equal(fresh.status, 'fresh');
    assert.equal(fresh.artifacts[0]?.freshness, 'fresh');
    assert.equal(fresh.checks.find((check) => check.name === 'artifact_integrity')?.status, 'passed');

    writeFileSync(join(f.run.authorization.workspace, 'outputs/report.md'), 'tampered');
    const changed = f.evidence.forRun('default', f.run);
    assert.equal(changed.status, 'stale');
    assert.equal(changed.version, fresh.version + 1);
    assert.equal(changed.artifacts[0]?.freshness, 'stale');
    assert.ok(changed.summary.unverified.some((item) => item.includes('交付产物在交付后被修改')));
    assert.ok(changed.openRisks.some((risk) => risk.code === 'ARTIFACT_CHANGED'));
    assert.equal(changed.checks.find((check) => check.name === 'artifact_integrity')?.status, 'failed');

    rmSync(join(f.run.authorization.workspace, 'outputs/report.md'));
    const missing = f.evidence.forRun('default', f.run);
    assert.equal(missing.status, 'stale');
    assert.equal(missing.version, changed.version + 1);
    assert.ok(missing.openRisks.some((risk) => risk.code === 'ARTIFACT_MISSING'));
  });

  test('缺验收为 partial，验收失败或运行失败为 blocked', () => {
    const missing = fixture();
    finish(missing.store, missing.run, { status: 'completed' });
    assert.equal(missing.evidence.forRun('default', missing.run).status, 'partial');

    const failedCheck = fixture();
    finish(failedCheck.store, failedCheck.run, {
      status: 'completed',
      verification: { status: 'failed', objective: '', checks: [{ ok: false, reason: '断言失败' }], evidence: [] },
    });
    const failedPack = failedCheck.evidence.forRun('default', failedCheck.run);
    assert.equal(failedPack.status, 'blocked');
    assert.ok(failedPack.openRisks.some((risk) => risk.code === 'VERIFICATION_FAILED'));
  });

  test('风险接受不能把 blocked 改成通过，且生成新版本并取代旧包', () => {
    const f = fixture();
    finish(f.store, f.run, { status: 'failed' });
    const blocked = f.evidence.forRun('default', f.run);
    assert.equal(blocked.status, 'blocked');
    f.evidence.acceptRisk('default', `run:${f.run.id}`, { scope: '已知失败可接受', remainingRisk: '结果不可用' });
    const next = f.evidence.forRun('default', f.run);
    assert.equal(next.status, 'blocked');
    assert.equal(next.version, 2);
    assert.equal(next.riskAcceptances.length, 1);
    const history = f.store.evidence.list('default', `run:${f.run.id}`);
    assert.equal(history.length, 2);
    assert.equal(history[0].status, 'blocked');
    assert.equal(history[0].version, 2);
    assert.equal(history[1].status, 'superseded');
    assert.ok(history[1].supersededAt);
  });

  test('相同输入复用当前包，输入变化生成新版本', () => {
    const f = fixture();
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const first = f.evidence.forRun('default', f.run);
    const again = f.evidence.forRun('default', f.run);
    assert.equal(again.id, first.id);
    assert.equal(again.version, 1);
    addArtifact(f.store, f.run.id);
    const changed = f.evidence.forRun('default', f.run);
    assert.equal(changed.version, 2);
    assert.notEqual(changed.id, first.id);
  });

  test('文献核验通过时证据包保持 fresh，并生成可追溯的核验引用', () => {
    const f = fixture();
    addToolCall(f.store, f.run.id, 'call-verify', 'verify_reference', {
      ok: true,
      evidence: [
        {
          kind: 'content',
          label: '题录核验通过 10.1234/good',
          ref: 'https://doi.org/10.1234/good',
          value: { status: 'matched', doi: '10.1234/good' },
        },
      ],
    });
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const pack = f.evidence.forRun('default', f.run);
    assert.equal(pack.status, 'fresh');
    assert.equal(pack.checks.find((check) => check.name === 'reference_verification')?.status, 'passed');
    assert.ok(pack.summary.verified.includes('参考文献核验通过 1 条'));
    assert.ok(
      pack.evidenceRefs.some(
        (ref) => ref.kind === 'verification' && ref.locator === 'https://doi.org/10.1234/good' && ref.label.includes('题录核验通过'),
      ),
    );
  });

  test('Word 修订跳过或全部未应用时暴露模块检查与风险，不伪装成 fresh', () => {
    const partial = fixture();
    writeArtifact(partial.run, 'outputs/run/review.docx', 'docx');
    addToolCall(partial.store, partial.run.id, 'call-patch', 'patch_document', {
      ok: true,
      evidence: [
        {
          artifact: true,
          kind: 'file',
          label: '修订.docx',
          ref: 'outputs/run/review.docx',
          value: {
            format: 'docx',
            appliedBlockIds: ['b1'],
            skipped: [{ blockId: 'b2', reason: '目标原文不匹配，请重新读取' }],
          },
        },
      ],
    });
    finish(partial.store, partial.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const partialPack = partial.evidence.forRun('default', partial.run);
    assert.equal(partialPack.artifacts.length, 1);
    assert.equal(partialPack.status, 'partial');
    assert.equal(partialPack.checks.find((check) => check.name === 'document_revision')?.status, 'partial');
    assert.ok(partialPack.summary.verified.includes('文档修订已应用 1 处'));
    assert.ok(partialPack.summary.unverified.includes('文档修订跳过 1 项'));
    assert.ok(partialPack.openRisks.some((risk) => risk.code === 'DOCUMENT_REVISION_SKIPPED' && risk.summary.includes('跳过 1 项')));

    const none = fixture();
    addToolCall(none.store, none.run.id, 'call-patch-none', 'patch_document', {
      ok: true,
      evidence: [
        {
          kind: 'content',
          label: 'Word 修订未应用',
          value: {
            format: 'docx',
            appliedBlockIds: [],
            skipped: [{ blockId: 'b1', reason: '目标处于修订、内容控件或组合对象中，无法安全修改' }],
          },
        },
      ],
    });
    finish(none.store, none.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const nonePack = none.evidence.forRun('default', none.run);
    assert.equal(nonePack.status, 'partial');
    assert.equal(nonePack.checks.find((check) => check.name === 'document_revision')?.status, 'failed');
    assert.ok(nonePack.summary.unverified.includes('文档修订未应用（跳过 1 项）'));
    assert.ok(nonePack.openRisks.some((risk) => risk.code === 'DOCUMENT_REVISION_NONE' && risk.severity === 'high'));
  });

  test('文献核验证据按 DOI 去重并暴露不一致与未核验风险', () => {
    const f = fixture();
    addToolCall(f.store, f.run.id, 'call-good', 'verify_reference', {
      ok: true,
      evidence: [{ kind: 'content', label: '题录核验通过 10.1234/good', value: { status: 'matched', doi: '10.1234/good' } }],
    });
    addToolCall(f.store, f.run.id, 'call-dup-1', 'verify_reference', {
      ok: true,
      evidence: [{ kind: 'content', label: '题录核验通过 10.1234/dup', value: { status: 'matched', doi: '10.1234/dup' } }],
    });
    addToolCall(f.store, f.run.id, 'call-dup-2', 'verify_reference', {
      ok: true,
      evidence: [
        {
          kind: 'content',
          label: '题录核验发现差异 10.1234/dup',
          value: { status: 'differences_found', doi: '10.1234/dup', differentFields: ['year'] },
        },
      ],
    });
    addToolCall(f.store, f.run.id, 'call-missing', 'verify_reference', {
      ok: true,
      evidence: [
        {
          kind: 'content',
          label: '题录未核验',
          value: { status: 'unverified', reasonCode: 'missing_doi' },
        },
      ],
    });
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const pack = f.evidence.forRun('default', f.run);
    assert.equal(pack.status, 'partial');
    assert.equal(pack.checks.find((check) => check.name === 'reference_verification')?.status, 'failed');
    assert.ok(pack.summary.verified.includes('参考文献核验通过 1 条'));
    assert.ok(pack.summary.unverified.includes('参考文献题录不一致 1 条'));
    assert.ok(pack.summary.unverified.includes('参考文献未核验 1 条'));
    assert.ok(pack.openRisks.some((risk) => risk.code === 'REFERENCE_MISMATCH' && risk.severity === 'high'));
    assert.ok(pack.openRisks.some((risk) => risk.code === 'REFERENCE_UNVERIFIED' && risk.summary.includes('缺少 DOI')));
    assert.ok(pack.evidenceRefs.some((ref) => ref.locator === 'https://doi.org/10.1234/dup'));
  });

  test('父任务证据包聚合子任务产物与模块证据', () => {
    const f = fixture();
    const child = {
      ...f.run,
      id: 'child-run',
      parentId: f.run.id,
      rootId: f.run.rootId,
      depth: f.run.depth + 1,
      objective: '子任务修订文档',
      createdAt: f.run.createdAt + 1,
      updatedAt: f.run.updatedAt + 1,
    };
    f.store.runs.create(child);
    writeArtifact(f.run, 'outputs/child/revision.docx', 'docx');
    addToolCall(f.store, child.id, 'child-patch', 'patch_document', {
      ok: true,
      evidence: [
        {
          artifact: true,
          kind: 'file',
          label: '子任务修订.docx',
          ref: 'outputs/child/revision.docx',
          value: {
            format: 'docx',
            version: 'child-v1',
            appliedBlockIds: ['b1'],
            skipped: [{ blockId: 'b2', reason: '目标原文不匹配，请重新读取' }],
          },
        },
      ],
    });
    finish(f.store, f.run, {
      status: 'completed',
      verification: { status: 'verified', objective: '', checks: [{ ok: true }], evidence: [] },
    });
    const pack = f.evidence.forRun('default', f.run);
    assert.ok(pack.artifacts.some((artifact) => artifact.locator === 'outputs/child/revision.docx'));
    assert.equal(pack.status, 'partial');
    assert.equal(pack.checks.find((check) => check.name === 'document_revision')?.status, 'partial');
    assert.ok(pack.summary.verified.includes('文档修订已应用 1 处'));
    assert.ok(pack.openRisks.some((risk) => risk.code === 'DOCUMENT_REVISION_SKIPPED'));
  });

  test('任务树产物聚合覆盖多级子任务', () => {
    const f = fixture();
    const child = {
      ...f.run,
      id: 'child-run',
      parentId: f.run.id,
      rootId: f.run.rootId,
      depth: f.run.depth + 1,
      objective: '子任务',
      createdAt: f.run.createdAt + 1,
      updatedAt: f.run.updatedAt + 1,
    };
    const grandchild = {
      ...child,
      id: 'grandchild-run',
      parentId: child.id,
      depth: f.run.depth + 2,
      objective: '孙任务',
      createdAt: f.run.createdAt + 2,
      updatedAt: f.run.updatedAt + 2,
    };
    f.store.runs.create(child);
    f.store.runs.create(grandchild);
    addToolCall(f.store, child.id, 'child-artifact', 'write_file', {
      ok: true,
      evidence: [{ artifact: true, kind: 'file', label: 'child.txt', ref: 'outputs/child.txt' }],
    });
    addToolCall(f.store, grandchild.id, 'grandchild-artifact', 'write_file', {
      ok: true,
      evidence: [{ artifact: true, kind: 'file', label: 'grandchild.txt', ref: 'outputs/grandchild.txt' }],
    });
    const refs = runTreeArtifacts(f.store.runs, f.run.id, 'default').map((artifact) => artifact.ref);
    assert.deepEqual(refs.sort(), ['outputs/child.txt', 'outputs/grandchild.txt']);
    assert.deepEqual(
      runTreeArtifacts(f.store.runs, f.run.id, 'other-tenant').map((artifact) => artifact.ref),
      [],
    );
  });

  test('框架修改：缺少验证 partial、验证失败 blocked、审阅后验证变化 stale、匹配 fresh', () => {
    const f = fixture();
    assert.equal(f.evidence.forChange('default', changeFixture({ validation: undefined })).status, 'partial');
    const failed = changeFixture({ validation: { ok: false, digest: 'digest-current', commands: [] } });
    assert.equal(f.evidence.forChange('default', failed).status, 'blocked');
    const stale = changeFixture({ validation: { ok: true, digest: 'old-digest', commands: [] } });
    const stalePack = f.evidence.forChange('default', stale);
    assert.equal(stalePack.status, 'stale');
    assert.equal(stalePack.displayTier, 'full_pack');
    const freshPack = f.evidence.forChange('default', changeFixture());
    assert.equal(freshPack.status, 'fresh');
    assert.equal(freshPack.riskHint.tags.includes('framework_kernel'), true);
  });

  test('风险分类器：未知不降级为 low，外部写与安全信号升级为 high', () => {
    const unknown = classifyRisk({ kind: 'run', tools: [], artifactKinds: [] });
    assert.equal(unknown.level, 'unknown');
    assert.ok(unknown.tags.includes('unknown'));
    const high = classifyRisk({
      kind: 'run',
      tools: [{ name: 'fetch_url', sideEffect: 'external' }],
      artifactKinds: [],
    });
    assert.equal(high.level, 'high');
    assert.ok(high.tags.includes('external_side_effect'));
    assert.ok(high.tags.includes('prompt_injection_sensitive'));
    const secure = classifyRisk({ kind: 'change', tools: [], files: [{ path: 'server/security-policy.ts' }], diffText: '+ok' });
    assert.equal(secure.level, 'high');
    assert.ok(secure.tags.includes('security_sensitive'));
    const docs = classifyRisk({ kind: 'change', tools: [], files: [{ path: 'docs/readme.md' }], diffText: '+doc' });
    assert.equal(docs.level, 'low');
    assert.deepEqual(docs.tags, ['docs_only']);
  });
});

function writeArtifact(run: RunRecord, ref: string, content = 'artifact') {
  const file = join(run.authorization.workspace, ref);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return createHash('sha256').update(content).digest('hex');
}

function addArtifact(store: Store, runId: string) {
  const run = store.runs.get(runId, 'default');
  const version = run ? writeArtifact(run, 'outputs/report.md', 'report') : '1';
  store.runs.startTool(runId, 'call-artifact', 'write_file', '{"path":"outputs/report.md"}');
  store.runs.finishTool(runId, 'call-artifact', {
    ok: true,
    evidence: [{ artifact: true, kind: 'file', label: '报告', ref: 'outputs/report.md', value: { version } }],
  });
}

function addToolCall(store: Store, runId: string, id: string, name: string, result: Parameters<Store['runs']['finishTool']>[2]) {
  store.runs.startTool(runId, id, name, '{}');
  store.runs.finishTool(runId, id, result);
}
