import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ToolResult } from '../../kernel/types';
import type { RunArtifact } from '../run-store';

/** 将带 artifact 引用的工具证据落盘；调用方负责在 evidence 非空时调用，避免空数组事务与全表扫描。 */
export function saveEvidenceArtifacts(
  db: Database.Database,
  runId: string,
  callId: string,
  evidenceItems: NonNullable<ToolResult['evidence']>,
  existingArtifacts: () => RunArtifact[],
): void {
  const existingByRef = new Map<string, RunArtifact>();
  for (const item of existingArtifacts()) existingByRef.set(item.ref, item);
  const saveArtifact = db.prepare('INSERT OR REPLACE INTO run_artifacts_v2 VALUES(?,?,?,?)');
  for (const evidence of evidenceItems) {
    if (!evidence.ref) continue;
    const existing = existingByRef.get(evidence.ref);
    const now = Date.now();
    const artifact: RunArtifact = {
      id: existing?.id ?? randomUUID(),
      runId,
      callId,
      kind: evidence.kind,
      label: evidence.label,
      ref: evidence.ref,
      createdAt: now,
      ...(evidence.value && typeof evidence.value === 'object' ? { metadata: evidence.value as RunArtifact['metadata'] } : {}),
    };
    saveArtifact.run(artifact.id, runId, artifact.ref, JSON.stringify(artifact));
    existingByRef.set(artifact.ref, artifact);
  }
}
