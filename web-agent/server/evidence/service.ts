import { createHash, randomUUID } from 'node:crypto';
import type { EvidenceRiskAcceptance, RunEvidencePack } from '../../contracts/api';
import type { FrameworkChange } from '../framework-changes';
import type { RunRecord } from '../../kernel/run';
import type { RunRepository } from '../run-store';
import { inspectMaterials, type MaterialInspection } from '../context/materials';
import { descendantRuns } from '../run/tree';
import { inspectArtifacts, type ArtifactFreshness } from './artifact-freshness';
import { buildChangeEvidence } from './collect-change';
import { buildRunEvidence, type RunEvidenceTool } from './collect';
import type { EvidenceRepository } from './repository';

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function toolSignals(tools: ReturnType<RunRepository['toolCalls']>): RunEvidenceTool[] {
  return tools.map((tool) => ({
    id: tool.id,
    name: tool.name,
    status: tool.status,
    sideEffect: tool.sideEffect,
    sideEffectOutcome: tool.sideEffectOutcome,
  }));
}

function sourceVersionOf(parts: unknown[]): string {
  return stableHash(['evidence-v1', ...parts]);
}

export interface RunInspectionStates {
  artifactState?: ArtifactFreshness;
  materialState?: MaterialInspection;
}

export class EvidenceService {
  constructor(
    private readonly repo: EvidenceRepository,
    private readonly runs: RunRepository,
  ) {}

  forRun(tenantId: string, run: RunRecord, now = Date.now(), precomputed?: RunInspectionStates): RunEvidencePack {
    const subjectKey = `run:${run.id}`;
    const treeIds = [run.id, ...descendantRuns(this.runs, run.id, tenantId).map((item) => item.id)];
    const artifacts = treeIds.flatMap((id) => this.runs.artifacts(id));
    const artifactState = precomputed?.artifactState ?? inspectArtifacts(run, artifacts);
    const materialState = precomputed?.materialState ?? inspectMaterials(run);
    const tools = toolSignals(this.runs.toolCalls(run.id));
    const toolEvidence = treeIds.flatMap((id) => this.runs.toolEvidence(id));
    const acceptances = this.repo.acceptances(tenantId, subjectKey);
    const cursor = this.runs.eventCursor(run.id);
    const sourceVersion = sourceVersionOf([
      run.updatedAt,
      run.status,
      run.prunedAt ?? null,
      run.verification ?? null,
      artifacts.map((item) => [item.id, item.kind, item.ref, item.metadata?.version ?? null]),
      artifactState.signature,
      materialState.signature,
      tools.map((item) => [item.id, item.name, item.status, item.sideEffect ?? null, item.sideEffectOutcome ?? null]),
      toolEvidence.map((item) => [item.callId, item.name, item.evidence]),
      acceptances.map((item) => item.id),
      cursor,
    ]);
    const latest = this.repo.latest(tenantId, subjectKey);
    if (latest?.sourceVersion === sourceVersion) return latest;
    const events = this.runs.events(run.id, Math.max(0, cursor - 50)).map((event) => `run:${run.id}:event:${event.seq}`);
    const pack = buildRunEvidence({
      id: randomUUID(),
      version: (latest?.version ?? 0) + 1,
      generatedAt: now,
      sourceVersion,
      run,
      artifacts,
      tools,
      acceptances,
      sourceEvents: events,
      toolEvidence,
      artifactState,
      materialState,
    });
    this.repo.saveVersion(tenantId, subjectKey, pack);
    return pack;
  }

  forChange(tenantId: string, change: FrameworkChange, now = Date.now()): RunEvidencePack {
    const subjectKey = `change:${change.id}`;
    const acceptances = this.repo.acceptances(tenantId, subjectKey);
    const sourceVersion = sourceVersionOf([
      change.state,
      change.review?.digest ?? null,
      change.review?.files.map((file) => [file.path, file.hash]) ?? null,
      change.validation?.digest ?? null,
      change.validation?.ok ?? null,
      change.validation?.commands.map((command) => [command.command, command.ok, command.output.length]) ?? null,
      acceptances.map((item) => item.id),
    ]);
    const latest = this.repo.latest(tenantId, subjectKey);
    if (latest?.sourceVersion === sourceVersion) return latest;
    const pack = buildChangeEvidence({
      id: randomUUID(),
      version: (latest?.version ?? 0) + 1,
      generatedAt: now,
      sourceVersion,
      change,
      acceptances,
    });
    this.repo.saveVersion(tenantId, subjectKey, pack);
    return pack;
  }

  acceptRisk(
    tenantId: string,
    subjectKey: string,
    input: { scope?: unknown; remainingRisk?: unknown; acceptedBy?: unknown },
  ): EvidenceRiskAcceptance {
    const scope = typeof input.scope === 'string' ? input.scope.trim() : '';
    const remainingRisk = typeof input.remainingRisk === 'string' ? input.remainingRisk.trim() : '';
    if (!scope || scope.length > 500) throw new Error('风险接受范围不能为空且不超过 500 字');
    if (!remainingRisk || remainingRisk.length > 1000) throw new Error('残余风险说明不能为空且不超过 1000 字');
    const acceptedBy = typeof input.acceptedBy === 'string' && input.acceptedBy.trim() ? input.acceptedBy.trim().slice(0, 80) : 'user';
    const record: EvidenceRiskAcceptance = {
      id: randomUUID(),
      subjectKey,
      scope,
      remainingRisk,
      acceptedBy,
      acceptedAt: Date.now(),
    };
    this.repo.addAcceptance(tenantId, record);
    return record;
  }
}
