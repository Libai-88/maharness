import { memoryFail as fail } from './errors';
import type { MemoryCandidate, MemoryCandidateStats } from './governance-types';
import { MAX_CANDIDATES_PER_TENANT } from './governance-store';
import type { MemoryRuntime } from './runtime';

const DAY_MS = 86_400_000;

export function candidateVectorKey(id: string): string {
  return `cand:${id}`;
}

export function cloneCandidateView(candidate: MemoryCandidate): MemoryCandidate {
  return {
    ...candidate,
    origin: { ...candidate.origin },
    originFingerprints: [...candidate.originFingerprints],
    conflictsWith: candidate.conflictsWith.map((conflict) => ({ ...conflict })),
  };
}

export function candidateStats(candidates: MemoryCandidate[]): MemoryCandidateStats {
  const stats: MemoryCandidateStats = { total: 0, pending: 0, promoted: 0, rejected: 0, duplicate: 0, expired: 0, conflicts: 0 };
  for (const candidate of candidates) {
    stats.total += 1;
    stats[candidate.status] += 1;
    if (candidate.status === 'pending' && candidate.conflictsWith.length > 0) stats.conflicts += 1;
  }
  return stats;
}

export function requireCandidate(runtime: MemoryRuntime, tenantId: string, id: string): MemoryCandidate {
  const candidate = runtime.candidates.find((item) => item.id === id && item.tenantId === tenantId);
  if (!candidate) throw fail(404, 'MEMORY_CANDIDATE_NOT_FOUND', '记忆候选不存在');
  return candidate;
}

export function requirePendingCandidate(runtime: MemoryRuntime, tenantId: string, id: string): MemoryCandidate {
  const candidate = requireCandidate(runtime, tenantId, id);
  if (candidate.status !== 'pending') throw fail(409, 'MEMORY_CANDIDATE_NOT_PENDING', '该候选已处理，请刷新列表');
  return candidate;
}

export function expireStaleCandidates(runtime: MemoryRuntime, tenantId: string, ttlDays: number, now: number): number {
  const cutoff = now - ttlDays * DAY_MS;
  let expired = 0;
  for (const candidate of runtime.candidates) {
    if (candidate.tenantId !== tenantId || candidate.status !== 'pending' || candidate.updatedAt >= cutoff) continue;
    candidate.status = 'expired';
    candidate.statusReason = '超过候选保留期自动过期';
    candidate.updatedAt = now;
    delete runtime.vectors[candidateVectorKey(candidate.id)];
    expired += 1;
  }
  return expired;
}

/** 候选队列容量控制：优先淘汰最旧的已处理记录；全是待处理时拒绝新增。 */
export function enforceCandidateCap(runtime: MemoryRuntime, tenantId: string): void {
  const tenantItems = runtime.candidates.filter((item) => item.tenantId === tenantId);
  if (tenantItems.length < MAX_CANDIDATES_PER_TENANT) return;
  const resolved = tenantItems.filter((item) => item.status !== 'pending').sort((a, b) => a.updatedAt - b.updatedAt);
  while (tenantItems.length >= MAX_CANDIDATES_PER_TENANT && resolved.length > 0) {
    const victim = resolved.shift();
    if (!victim) break;
    const index = runtime.candidates.indexOf(victim);
    if (index >= 0) runtime.candidates.splice(index, 1);
    delete runtime.vectors[candidateVectorKey(victim.id)];
    tenantItems.splice(tenantItems.indexOf(victim), 1);
  }
  if (tenantItems.length >= MAX_CANDIDATES_PER_TENANT) {
    throw fail(409, 'MEMORY_CANDIDATE_LIMIT', `待处理记忆候选已达上限（${MAX_CANDIDATES_PER_TENANT} 条），请先处理`);
  }
}
