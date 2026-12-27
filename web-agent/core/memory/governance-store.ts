import type { MemoryCandidate, MemoryCandidateKind, MemoryCandidateStatus, MemoryGovernancePolicy } from './governance-types';
import type { ForgetQueueReason, ForgetQueueStatus, MemoryForgetItem } from './forget-types';

export const DEFAULT_POLICY: MemoryGovernancePolicy = {
  autoExtract: true,
  autoPromote: false,
  promoteThreshold: 0.88,
  dedupeThreshold: 0.88,
  conflictThreshold: 0.72,
  staleDays: 90,
  lowConfidence: 0.5,
  candidateTtlDays: 30,
};

export const MAX_CANDIDATES_PER_TENANT = 300;
export const MAX_FORGET_ITEMS_PER_TENANT = 200;

const CANDIDATE_STATUS = new Set<MemoryCandidateStatus>(['pending', 'promoted', 'rejected', 'duplicate', 'expired']);
const CANDIDATE_KINDS = new Set<MemoryCandidateKind>(['preference', 'constraint', 'decision', 'identity', 'fact', 'lesson', 'other']);
const FORGET_REASONS = new Set<ForgetQueueReason>(['stale', 'low_confidence', 'expired']);
const FORGET_STATUS = new Set<ForgetQueueStatus>(['pending', 'kept', 'forgotten']);
const SOURCES = new Set(['user', 'agent', 'tool', 'import', 'system']);

function clamp01(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function enumOf<T extends string>(value: unknown, allowed: Set<T>, fallback: T): T {
  return allowed.has(value as T) ? (value as T) : fallback;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function capPerTenant<T extends { tenantId: string }>(items: T[], max: number): T[] {
  const counts = new Map<string, number>();
  return items.filter((item) => {
    const count = (counts.get(item.tenantId) ?? 0) + 1;
    counts.set(item.tenantId, count);
    return count <= max;
  });
}

export function normalizePolicy(raw: unknown): MemoryGovernancePolicy {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    autoExtract: src.autoExtract === undefined ? DEFAULT_POLICY.autoExtract : src.autoExtract === true,
    autoPromote: src.autoPromote === true,
    promoteThreshold: clamp01(src.promoteThreshold ?? DEFAULT_POLICY.promoteThreshold, DEFAULT_POLICY.promoteThreshold),
    dedupeThreshold: clamp01(src.dedupeThreshold ?? DEFAULT_POLICY.dedupeThreshold, DEFAULT_POLICY.dedupeThreshold),
    conflictThreshold: clamp01(src.conflictThreshold ?? DEFAULT_POLICY.conflictThreshold, DEFAULT_POLICY.conflictThreshold),
    staleDays: Math.trunc(bounded(src.staleDays, DEFAULT_POLICY.staleDays, 1, 3650)),
    lowConfidence: clamp01(src.lowConfidence ?? DEFAULT_POLICY.lowConfidence, DEFAULT_POLICY.lowConfidence),
    candidateTtlDays: Math.trunc(bounded(src.candidateTtlDays, DEFAULT_POLICY.candidateTtlDays, 1, 365)),
  };
}

function buildOrigin(raw: unknown): MemoryCandidate['origin'] {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: MemoryCandidate['origin'] = {};
  const sessionId = cleanText(src.sessionId, 64);
  if (sessionId) out.sessionId = sessionId;
  const runId = cleanText(src.runId, 64);
  if (runId) out.runId = runId;
  const messageId = cleanText(src.messageId, 64);
  if (messageId) out.messageId = messageId;
  const excerpt = cleanText(src.excerpt, 200);
  if (excerpt) out.excerpt = excerpt;
  return out;
}

function conflictReason(value: unknown): MemoryCandidate['conflictsWith'][number]['reason'] {
  return value === 'antonym' || value === 'value_mismatch' ? value : 'negation';
}

function buildConflicts(raw: unknown): MemoryCandidate['conflictsWith'] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryCandidate['conflictsWith'] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const src = item as Record<string, unknown>;
    const factId = cleanText(src.factId, 64);
    if (!factId) continue;
    out.push({ factId, score: clamp01(src.score, 0), reason: conflictReason(src.reason) });
    if (out.length >= 20) break;
  }
  return out;
}

function buildFingerprints(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.length <= 128).slice(0, 20);
}

export function normalizeCandidate(raw: unknown): MemoryCandidate | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const id = cleanText(src.id, 64);
  const text = cleanText(src.text, 1000);
  if (!id || !text) return undefined;
  const now = numberOr(src.createdAt, Date.now());
  return {
    id,
    tenantId: cleanText(src.tenantId, 64) || 'default',
    text,
    normalizedKey: cleanText(src.normalizedKey, 200) || text.toLowerCase(),
    kind: enumOf(src.kind, CANDIDATE_KINDS, 'other'),
    source: enumOf(String(src.source), SOURCES as Set<string>, 'user') as MemoryCandidate['source'],
    confidence: clamp01(src.confidence, 0.8),
    score: clamp01(src.score, 0.5),
    status: enumOf(src.status, CANDIDATE_STATUS, 'pending'),
    statusReason: cleanText(src.statusReason, 120) || undefined,
    createdAt: now,
    updatedAt: numberOr(src.updatedAt, now),
    lastSeenAt: numberOr(src.lastSeenAt, now),
    seenCount: Math.max(1, Math.trunc(bounded(src.seenCount, 1, 1, 1000))),
    origin: buildOrigin(src.origin),
    originFingerprints: buildFingerprints(src.originFingerprints),
    promotedFactId: cleanText(src.promotedFactId, 64) || undefined,
    duplicateOf: cleanText(src.duplicateOf, 64) || undefined,
    conflictsWith: buildConflicts(src.conflictsWith),
  };
}

export function sanitizeCandidates(raw: unknown): MemoryCandidate[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: MemoryCandidate[] = [];
  for (const item of raw) {
    const candidate = normalizeCandidate(item);
    if (!candidate) continue;
    const key = `${candidate.tenantId}\0${candidate.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return capPerTenant(out, MAX_CANDIDATES_PER_TENANT);
}

function buildForgetItem(src: Record<string, unknown>): MemoryForgetItem | undefined {
  const id = cleanText(src.id, 64);
  const factId = cleanText(src.factId, 64);
  if (!id || !factId) return undefined;
  const now = numberOr(src.createdAt, Date.now());
  return {
    id,
    tenantId: cleanText(src.tenantId, 64) || 'default',
    factId,
    factText: cleanText(src.factText, 500),
    reason: enumOf(src.reason, FORGET_REASONS, 'stale'),
    score: clamp01(src.score, 0.5),
    status: enumOf(src.status, FORGET_STATUS, 'pending'),
    createdAt: now,
    updatedAt: numberOr(src.updatedAt, now),
    reviewAt: numberOr(src.reviewAt, now),
    forgottenAt: optionalNumber(src.forgottenAt),
    keptAt: optionalNumber(src.keptAt),
  };
}

export function sanitizeForgetQueue(raw: unknown): MemoryForgetItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: MemoryForgetItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = buildForgetItem(item as Record<string, unknown>);
    if (!entry) continue;
    const key = `${entry.tenantId}\0${entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return capPerTenant(out, MAX_FORGET_ITEMS_PER_TENANT);
}
