import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RunRecord } from '../../kernel/run';
import { Store } from '../db';
import { buildContextSnapshot, diffContext } from '../context/fabric';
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mh-context-'));
  roots.push(root);
  const store = new Store(':memory:');
  const session = store.createSession('fixture-model', 'fixture', 'default');
  const run: RunRecord = {
    id: `run-${randomUUID()}`,
    sessionId: session.id,
    tenantId: 'default',
    rootId: 'root',
    depth: 0,
    objective: '检查统一引用',
    providerId: 'fixture',
    model: 'fixture-model',
    status: 'running',
    createdAt: 1_000,
    updatedAt: 2_000,
    cost: 0,
    tokensIn: 0,
    tokensOut: 0,
    authorization: { workspace: root, projectRoot: root, profile: 'standard', readOnly: false, revision: 0 },
  };
  return { store, root, run };
}

function addArtifact(store: Store, run: RunRecord, ref: string, content: string): string {
  const file = join(run.authorization.workspace, ref);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  const version = createHash('sha256').update(content).digest('hex');
  const callId = `call-${randomUUID()}`;
  store.runs.startTool(run.id, callId, 'write_file', JSON.stringify({ path: ref }));
  store.runs.finishTool(run.id, callId, {
    ok: true,
    evidence: [{ artifact: true, kind: 'file', label: ref, ref, value: { version } }],
  });
  return version;
}

function complete(store: Store, run: RunRecord): RunRecord {
  store.runs.update(run, {
    status: 'completed',
    verification: { status: 'verified', objective: run.objective, checks: [{ ok: true }], evidence: [] },
  });
  return store.runs.get(run.id, run.tenantId)!;
}

describe('统一引用与失效上下文', () => {
  test('上下文聚合资料、任务树产物与证据，资料变化产生失效和差异', () => {
    const f = fixture();
    const input = join(f.root, 'input.txt');
    writeFileSync(input, 'v1');
    const material = f.store.materials.register('default', f.root, 'input.txt', f.root);
    const run = { ...f.run, materials: [material] };
    f.store.runs.create(run);
    addArtifact(f.store, run, 'outputs/report.md', 'report');
    const child: RunRecord = {
      ...run,
      id: `child-${randomUUID()}`,
      parentId: run.id,
      depth: 1,
      objective: '子任务',
      createdAt: 1_001,
      updatedAt: 1_001,
    };
    f.store.runs.create(child);
    addArtifact(f.store, child, 'outputs/child.md', 'child');
    const completed = complete(f.store, run);

    const before = buildContextSnapshot(f.store, completed);
    assert.equal(before.fresh, true);
    assert.ok(before.objects.some((object) => object.kind === 'material' && object.freshness === 'fresh'));
    assert.ok(before.objects.some((object) => object.kind === 'artifact' && object.sourceRunId === child.id));
    assert.ok(before.objects.some((object) => object.kind === 'evidence' && object.freshness === 'fresh'));

    writeFileSync(input, 'v2');
    const after = buildContextSnapshot(f.store, completed);
    assert.equal(after.fresh, false);
    assert.ok(after.invalidated.some((item) => item.code === 'MATERIAL_CHANGED' && item.ref.startsWith('material:')));
    assert.ok(after.invalidated.some((item) => item.code === 'EVIDENCE_STALE'));
    assert.notEqual(before.signature, after.signature);

    const stalePack = new EvidenceService(f.store.evidence, f.store.runs).forRun('default', completed);
    assert.equal(stalePack.status, 'stale');
    assert.equal(stalePack.checks.find((check) => check.name === 'material_integrity')?.status, 'failed');
    assert.ok(stalePack.openRisks.some((risk) => risk.code === 'MATERIAL_CHANGED'));
    assert.ok(stalePack.evidenceRefs.some((ref) => ref.kind === 'material' && ref.freshness === 'stale'));

    const diff = diffContext(before, after);
    assert.ok(diff.changed.some((item) => item.after.kind === 'material' && item.after.freshness === 'stale'));
    assert.ok(diff.invalidated.some((item) => item.code === 'MATERIAL_CHANGED'));

    const withoutMaterial = buildContextSnapshot(f.store, { ...completed, materials: [] });
    assert.ok(diffContext(before, withoutMaterial).removed.some((object) => object.kind === 'material'));
  });

  test('产物缺失会让上下文失效并传递到证据引用', () => {
    const f = fixture();
    f.store.runs.create(f.run);
    addArtifact(f.store, f.run, 'outputs/report.md', 'report');
    const completed = complete(f.store, f.run);
    const before = buildContextSnapshot(f.store, completed);
    assert.equal(before.fresh, true);

    rmSync(join(f.root, 'outputs/report.md'));
    const after = buildContextSnapshot(f.store, completed);
    assert.equal(after.fresh, false);
    assert.ok(after.invalidated.some((item) => item.code === 'ARTIFACT_MISSING'));
    assert.ok(after.invalidated.some((item) => item.code === 'EVIDENCE_STALE'));
    assert.equal(after.objects.find((object) => object.kind === 'evidence')?.freshness, 'stale');
    const diff = diffContext(before, after);
    assert.ok(diff.invalidated.some((item) => item.code === 'ARTIFACT_MISSING'));
  });

  test('受保护路径的资料和产物不会被读取并触发失效', () => {
    const f = fixture();
    mkdirSync(join(f.root, 'data'), { recursive: true });
    writeFileSync(join(f.root, 'data', 'secret.txt'), 'secret');
    const version = createHash('sha256').update('secret').digest('hex');
    const material = {
      id: `mat-${randomUUID()}`,
      tenantId: 'default',
      workspace: f.root,
      path: 'data/secret.txt',
      name: 'secret.txt',
      format: 'txt',
      size: 6,
      version,
      createdAt: 1,
    };
    const run = { ...f.run, materials: [material] };
    f.store.runs.create(run);
    addArtifact(f.store, run, '.env', 'TOKEN=secret');
    const completed = complete(f.store, run);

    const pack = new EvidenceService(f.store.evidence, f.store.runs).forRun('default', completed);
    assert.equal(pack.status, 'stale');
    assert.ok(pack.openRisks.some((risk) => risk.code === 'MATERIAL_DENIED'));
    assert.ok(pack.openRisks.some((risk) => risk.code === 'ARTIFACT_DENIED'));
    const context = buildContextSnapshot(f.store, completed, { evidence: pack });
    assert.equal(context.fresh, false);
    assert.ok(context.invalidated.some((item) => item.code === 'MATERIAL_DENIED'));
    assert.ok(context.invalidated.some((item) => item.code === 'ARTIFACT_DENIED'));
  });

  test('项目根位于工作区子目录时，项目根下的受保护路径也不会被读取', () => {
    const f = fixture();
    const projectRoot = join(f.root, 'maharness', 'web-agent');
    const ref = 'maharness/web-agent/data/secret.txt';
    mkdirSync(join(projectRoot, 'data'), { recursive: true });
    writeFileSync(join(f.root, ref), 'secret');
    const version = createHash('sha256').update('secret').digest('hex');
    const material = {
      id: `mat-${randomUUID()}`,
      tenantId: 'default',
      workspace: f.root,
      path: ref,
      name: 'secret.txt',
      format: 'txt',
      size: 6,
      version,
      createdAt: 1,
    };
    const run = { ...f.run, authorization: { ...f.run.authorization, projectRoot }, materials: [material] };
    f.store.runs.create(run);
    addArtifact(f.store, run, ref, 'secret');
    const completed = complete(f.store, run);

    const pack = new EvidenceService(f.store.evidence, f.store.runs).forRun('default', completed);
    assert.equal(pack.status, 'stale');
    assert.ok(pack.openRisks.some((risk) => risk.code === 'MATERIAL_DENIED'));
    assert.ok(pack.openRisks.some((risk) => risk.code === 'ARTIFACT_DENIED'));

    const context = buildContextSnapshot(f.store, completed, { evidence: pack });
    assert.equal(context.fresh, false);
    assert.ok(context.invalidated.some((item) => item.code === 'MATERIAL_DENIED'));
    assert.ok(context.invalidated.some((item) => item.code === 'ARTIFACT_DENIED'));
  });
});
