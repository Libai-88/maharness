import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FrameworkChange } from '../framework-changes';
import type { RunRecord } from '../../kernel/run';
import { Store } from '../db';
import { classifyRisk } from '../evidence/risk';
import { EvidenceService } from '../evidence/service';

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

function addArtifact(store: Store, runId: string) {
  store.runs.startTool(runId, 'call-artifact', 'write_file', '{"path":"outputs/report.md"}');
  store.runs.finishTool(runId, 'call-artifact', {
    ok: true,
    evidence: [{ artifact: true, kind: 'file', label: '报告', ref: 'outputs/report.md', value: { version: '1' } }],
  });
}
