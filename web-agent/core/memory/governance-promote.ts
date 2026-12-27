import { randomUUID } from 'node:crypto';
import { candidateVectorKey, cloneCandidateView, requirePendingCandidate } from './candidate-utils';
import { memoryFail as fail } from './errors';
import type { ParsedPromoteOptions } from './governance-input';
import type { MemoryCandidate, MemoryPromotionResult } from './governance-types';
import { MAX_FACTS_PER_TENANT, type MemoryRuntime } from './runtime';
import { buildFact } from './schema';
import { detectSemanticConflicts, findDuplicateFact } from './semantic-conflicts';

function tenantFacts(runtime: MemoryRuntime, tenantId: string) {
  return runtime.facts.filter((fact) => fact.tenantId === tenantId);
}

function markDuplicate(
  runtime: MemoryRuntime,
  candidate: MemoryCandidate,
  factId: string,
  score: number,
  now: number,
): MemoryPromotionResult {
  const target = runtime.facts.find((fact) => fact.id === factId);
  if (target) {
    target.reinforceCount = (target.reinforceCount ?? 0) + 1;
    target.lastConfirmedAt = now;
    target.confidence = Math.max(target.confidence, candidate.confidence);
  }
  candidate.status = 'duplicate';
  candidate.duplicateOf = factId;
  candidate.promotedFactId = factId;
  candidate.conflictsWith = [];
  candidate.statusReason = `与已有记忆重复（相似度 ${score.toFixed(2)}），已合并证据`;
  candidate.updatedAt = now;
  delete runtime.vectors[candidateVectorKey(candidate.id)];
  return { outcome: 'duplicate', candidate: cloneCandidateView(candidate), factId, conflicts: [] };
}

function linkConflicts(runtime: MemoryRuntime, factId: string, conflicts: MemoryCandidate['conflictsWith']): string[] {
  const ids: string[] = [];
  for (const conflict of conflicts) {
    const target = runtime.facts.find((fact) => fact.id === conflict.factId);
    if (!target) continue;
    ids.push(target.id);
    if (!target.conflictsWith.includes(factId)) target.conflictsWith.push(factId);
  }
  return ids;
}

/** 同步晋升：查重（重复则合并证据）→ 语义冲突记录/自动晋升拦截 → 配额校验 → 建事实并互链冲突。 */
export function promoteCandidateSync(
  runtime: MemoryRuntime,
  tenantId: string,
  id: string,
  options: ParsedPromoteOptions,
  vector: number[] | undefined,
  now: number,
): MemoryPromotionResult {
  const candidate = requirePendingCandidate(runtime, tenantId, id);
  const key = candidateVectorKey(id);
  const effectiveVector = vector ?? runtime.vectors[key];
  const facts = tenantFacts(runtime, tenantId);
  const duplicate = findDuplicateFact(candidate.text, effectiveVector, facts, runtime.vectors, runtime.policy.dedupeThreshold, now);
  if (duplicate) return markDuplicate(runtime, candidate, duplicate.factId, duplicate.score, now);

  const conflicts = detectSemanticConflicts(candidate.text, effectiveVector, facts, runtime.vectors, runtime.policy.conflictThreshold, now);
  candidate.conflictsWith = conflicts;
  candidate.updatedAt = now;
  if (options.auto && conflicts.length > 0) {
    if (effectiveVector) runtime.vectors[key] = effectiveVector;
    return { outcome: 'conflict', candidate: cloneCandidateView(candidate), conflicts };
  }
  if (facts.length >= MAX_FACTS_PER_TENANT) {
    throw fail(409, 'MEMORY_LIMIT_REACHED', `长期记忆已达上限（${MAX_FACTS_PER_TENANT} 条），请先删除或清理`);
  }
  const fact = buildFact(randomUUID(), candidate.text, now, {
    source: candidate.source,
    confidence: options.confidence ?? candidate.confidence,
    pinned: options.pinned === true,
    ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
    conflictsWith: [],
    tenantId,
  });
  runtime.facts.push(fact);
  fact.conflictsWith = linkConflicts(runtime, fact.id, conflicts);
  if (effectiveVector) runtime.vectors[fact.id] = effectiveVector;
  delete runtime.vectors[key];
  candidate.status = 'promoted';
  candidate.promotedFactId = fact.id;
  candidate.updatedAt = now;
  delete candidate.statusReason;
  return { outcome: 'promoted', candidate: cloneCandidateView(candidate), factId: fact.id, conflicts };
}

/** 语义查重/冲突复检：写入候选向量并刷新候选的冲突列表。 */
export function analyzeCandidateSync(
  runtime: MemoryRuntime,
  tenantId: string,
  candidate: MemoryCandidate,
  vector: number[] | undefined,
  now: number,
): number {
  if (candidate.status !== 'pending') return candidate.conflictsWith.length;
  const key = candidateVectorKey(candidate.id);
  const effectiveVector = vector ?? runtime.vectors[key];
  if (effectiveVector) runtime.vectors[key] = effectiveVector;
  const conflicts = detectSemanticConflicts(
    candidate.text,
    effectiveVector,
    tenantFacts(runtime, tenantId),
    runtime.vectors,
    runtime.policy.conflictThreshold,
    now,
  );
  candidate.conflictsWith = conflicts;
  candidate.updatedAt = now;
  return conflicts.length;
}
