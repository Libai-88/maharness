import { createHash } from 'node:crypto';
import type { EvidenceReference, RunEvidencePack } from '../../contracts/api';
import type { RunRecord } from '../../kernel/run';
import { inspectArtifacts, type ArtifactFreshness } from '../evidence/artifact-freshness';
import type { EvidenceRepository } from '../evidence/repository';
import { EvidenceService, type RunInspectionStates } from '../evidence/service';
import { runTreeArtifacts } from '../run/tree';
import type { RunRepository } from '../run-store';
import { inspectMaterials, type MaterialInspection } from './materials';

export interface ContextStore {
  runs: RunRepository;
  evidence: EvidenceRepository;
}

export interface ContextObject {
  ref: string;
  kind: 'material' | 'artifact' | 'evidence';
  label: string;
  version?: string;
  locator: string;
  trust: 'user' | 'untrusted' | 'core';
  scope: 'run' | 'task_tree';
  freshness: EvidenceReference['freshness'];
  sourceRunId?: string;
}

export interface ContextInvalidation {
  ref: string;
  code: string;
  reason: string;
}

export interface ContextSnapshot {
  runId: string;
  objects: ContextObject[];
  invalidated: ContextInvalidation[];
  fresh: boolean;
  signature: string;
}

export interface ContextDiff {
  added: ContextObject[];
  removed: ContextObject[];
  changed: Array<{ before: ContextObject; after: ContextObject }>;
  invalidated: ContextInvalidation[];
}

function signatureOf(runId: string, objects: ContextObject[], invalidated: ContextInvalidation[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        runId,
        objects: objects.map((object) => [object.ref, object.kind, object.locator, object.version ?? null, object.freshness]),
        invalidated: invalidated.map((item) => [item.ref, item.code]),
      }),
    )
    .digest('hex');
}

function materialObjects(inspection: MaterialInspection, invalidated: ContextInvalidation[]): ContextObject[] {
  invalidated.push(...inspection.invalidated);
  return inspection.items.map((item) => ({
    ref: item.ref,
    kind: 'material' as const,
    label: item.material.name,
    version: item.material.version,
    locator: item.material.path,
    trust: 'untrusted' as const,
    scope: 'run' as const,
    freshness: item.freshness,
  }));
}

function artifactObjects(
  artifacts: ReturnType<typeof runTreeArtifacts>,
  state: ArtifactFreshness,
  invalidated: ContextInvalidation[],
): ContextObject[] {
  const staleByRef = new Map(state.invalidated.map((item) => [item.ref, item]));
  return artifacts.slice(0, 50).flatMap((artifact, index) => {
    const reference = state.refs[index];
    if (!reference) return [];
    const version = artifact.metadata?.version;
    const ref = `artifact:${artifact.id}@${version ?? 'unknown'}`;
    const stale = staleByRef.get(reference.id);
    if (stale) invalidated.push({ ref, code: stale.code, reason: stale.reason });
    return [
      {
        ref,
        kind: 'artifact' as const,
        label: artifact.label,
        ...(version ? { version } : {}),
        locator: artifact.ref,
        trust: 'untrusted' as const,
        scope: 'task_tree' as const,
        freshness: reference.freshness,
        sourceRunId: artifact.runId,
      },
    ];
  });
}

function evidenceObject(run: RunRecord, pack: RunEvidencePack, invalidated: ContextInvalidation[]): ContextObject {
  const ref = `evidence:${run.id}@v${pack.version}`;
  const freshness: EvidenceReference['freshness'] = pack.status === 'fresh' ? 'fresh' : pack.status === 'partial' ? 'unknown' : 'stale';
  if (pack.status === 'stale' || pack.status === 'superseded') {
    invalidated.push({ ref, code: 'EVIDENCE_STALE', reason: `交付证据状态为 ${pack.status}` });
  }
  if (pack.status === 'blocked') {
    invalidated.push({ ref, code: 'EVIDENCE_BLOCKED', reason: '交付证据存在阻断风险' });
  }
  return {
    ref,
    kind: 'evidence',
    label: '交付证据包',
    version: `v${pack.version}`,
    locator: `run:${run.id}:evidence`,
    trust: 'core',
    scope: 'task_tree',
    freshness,
  };
}

export function buildContextSnapshot(
  store: ContextStore,
  run: RunRecord,
  options: { evidence?: RunEvidencePack } & RunInspectionStates = {},
): ContextSnapshot {
  const invalidated: ContextInvalidation[] = [];
  const materialState = options.materialState ?? inspectMaterials(run);
  const objects: ContextObject[] = materialObjects(materialState, invalidated);
  const artifacts = runTreeArtifacts(store.runs, run.id, run.tenantId);
  const artifactState = options.artifactState ?? inspectArtifacts(run, artifacts);
  objects.push(...artifactObjects(artifacts, artifactState, invalidated));
  const evidence =
    options.evidence ??
    new EvidenceService(store.evidence, store.runs).forRun(run.tenantId, run, Date.now(), { artifactState, materialState });
  objects.push(evidenceObject(run, evidence, invalidated));
  return {
    runId: run.id,
    objects,
    invalidated,
    fresh: invalidated.length === 0,
    signature: signatureOf(run.id, objects, invalidated),
  };
}

export function diffContext(previous: ContextSnapshot, next: ContextSnapshot): ContextDiff {
  const before = new Map(previous.objects.map((object) => [object.ref, object]));
  const after = new Map(next.objects.map((object) => [object.ref, object]));
  const added = next.objects.filter((object) => !before.has(object.ref));
  const removed = previous.objects.filter((object) => !after.has(object.ref));
  const changed: ContextDiff['changed'] = [];
  for (const object of next.objects) {
    const prior = before.get(object.ref);
    if (prior && JSON.stringify(prior) !== JSON.stringify(object)) changed.push({ before: prior, after: object });
  }
  const seen = new Set(previous.invalidated.map((item) => `${item.ref}:${item.code}`));
  const invalidated = next.invalidated.filter((item) => !seen.has(`${item.ref}:${item.code}`));
  return { added, removed, changed, invalidated };
}
