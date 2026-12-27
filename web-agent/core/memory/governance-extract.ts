import { createHash, randomUUID } from 'node:crypto';
import { candidateStats, cloneCandidateView, enforceCandidateCap, expireStaleCandidates } from './candidate-utils';
import type { ParsedExtractInput, ParsedExtractMessage } from './governance-input';
import type { MemoryCandidate, MemoryExtractResult } from './governance-types';
import { extractMemoryCandidatesFromText, normalizeMemoryKey, type ExtractedMemory } from './extract-rules';
import { detectSemanticConflicts } from './semantic-conflicts';
import type { MemoryRuntime } from './runtime';

interface ExtractSink {
  created: MemoryCandidate[];
  updated: MemoryCandidate[];
  skipped: MemoryExtractResult['skipped'];
  pendingIds: string[];
}

interface ExtractCursor {
  sessionId: string;
  runId: string;
  now: number;
}

function fingerprintOf(sessionId: string, runId: string, messageId: string, content: string): string {
  return createHash('sha256')
    .update(`${sessionId}\0${runId}\0${messageId}\0${normalizeMemoryKey(content)}`)
    .digest('hex')
    .slice(0, 32);
}

function refreshLexicalConflicts(runtime: MemoryRuntime, tenantId: string, candidate: MemoryCandidate, now: number): void {
  const tenantFacts = runtime.facts.filter((fact) => fact.tenantId === tenantId);
  candidate.conflictsWith = detectSemanticConflicts(
    candidate.text,
    undefined,
    tenantFacts,
    runtime.vectors,
    runtime.policy.conflictThreshold,
    now,
  );
}

function mergeIntoExisting(candidate: MemoryCandidate, item: ExtractedMemory, fingerprint: string, now: number): 'updated' | 'skipped' {
  if (candidate.originFingerprints.includes(fingerprint)) return 'skipped';
  if (candidate.status === 'rejected') return 'skipped';
  if (candidate.status === 'promoted' || candidate.status === 'duplicate') return 'skipped';
  candidate.originFingerprints = [...candidate.originFingerprints, fingerprint].slice(-20);
  candidate.seenCount += 1;
  candidate.lastSeenAt = now;
  candidate.updatedAt = now;
  candidate.confidence = Math.min(0.98, Math.max(candidate.confidence, item.confidence) + 0.01);
  candidate.score = Math.min(1, Math.max(candidate.score, item.score) + 0.02);
  if (candidate.status === 'expired') {
    candidate.status = 'pending';
    delete candidate.statusReason;
  }
  return 'updated';
}

function newCandidate(
  tenantId: string,
  item: ExtractedMemory,
  key: string,
  input: ParsedExtractInput,
  sourceContent: { id?: string; content: string },
  fingerprint: string,
  now: number,
): MemoryCandidate {
  return {
    id: `cand-${randomUUID()}`,
    tenantId,
    text: item.text,
    normalizedKey: key,
    kind: item.kind,
    source: item.source,
    confidence: item.confidence,
    score: item.score,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
    seenCount: 1,
    origin: {
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(sourceContent.id ? { messageId: sourceContent.id } : {}),
      excerpt: sourceContent.content.slice(0, 160),
    },
    originFingerprints: [fingerprint],
    conflictsWith: [],
  };
}

function mergeExisting(
  runtime: MemoryRuntime,
  tenantId: string,
  existing: MemoryCandidate,
  item: ExtractedMemory,
  fingerprint: string,
  now: number,
  sink: ExtractSink,
): void {
  const outcome = mergeIntoExisting(existing, item, fingerprint, now);
  if (outcome === 'skipped') {
    const reason = existing.status === 'rejected' ? 'rejected_before' : 'already_processed';
    sink.skipped.push({ reason, excerpt: item.text.slice(0, 80) });
    return;
  }
  if (existing.status === 'pending') refreshLexicalConflicts(runtime, tenantId, existing, now);
  sink.updated.push(existing);
  if (existing.status === 'pending') sink.pendingIds.push(existing.id);
}

function processItem(
  runtime: MemoryRuntime,
  tenantId: string,
  item: ExtractedMemory,
  message: ParsedExtractMessage,
  input: ParsedExtractInput,
  fingerprint: string,
  cursor: ExtractCursor,
  sink: ExtractSink,
): void {
  const key = normalizeMemoryKey(item.text);
  if (!key) return;
  const existing = runtime.candidates.find((candidate) => candidate.tenantId === tenantId && candidate.normalizedKey === key);
  if (existing) {
    mergeExisting(runtime, tenantId, existing, item, fingerprint, cursor.now, sink);
    return;
  }
  enforceCandidateCap(runtime, tenantId);
  const candidate = newCandidate(tenantId, item, key, input, message, fingerprint, cursor.now);
  refreshLexicalConflicts(runtime, tenantId, candidate, cursor.now);
  runtime.candidates.push(candidate);
  sink.created.push(candidate);
  sink.pendingIds.push(candidate.id);
}

function processMessage(
  runtime: MemoryRuntime,
  tenantId: string,
  message: ParsedExtractMessage,
  input: ParsedExtractInput,
  cursor: ExtractCursor,
  sink: ExtractSink,
): void {
  const scan = extractMemoryCandidatesFromText(message.content);
  if (scan.items.length === 0) {
    const sensitive = scan.skipped.find((item) => item.reason === 'sensitive');
    sink.skipped.push(sensitive ?? { reason: 'no-signal', excerpt: message.content.slice(0, 80) });
    return;
  }
  const fingerprint = fingerprintOf(cursor.sessionId, cursor.runId, message.id ?? '', message.content);
  for (const item of scan.items) processItem(runtime, tenantId, item, message, input, fingerprint, cursor, sink);
}

export interface ExtractSyncResult {
  result: MemoryExtractResult;
  pendingIds: string[];
}

/** 同步抽取：只产出/更新待审核候选（不直接写长期记忆），由调用方包在事务里。 */
export function extractCandidatesSync(runtime: MemoryRuntime, tenantId: string, input: ParsedExtractInput, now: number): ExtractSyncResult {
  expireStaleCandidates(runtime, tenantId, runtime.policy.candidateTtlDays, now);
  const sink: ExtractSink = { created: [], updated: [], skipped: [], pendingIds: [] };
  const cursor: ExtractCursor = { sessionId: input.sessionId ?? '', runId: input.runId ?? '', now };
  for (const message of input.messages) processMessage(runtime, tenantId, message, input, cursor, sink);
  const all = runtime.candidates.filter((candidate) => candidate.tenantId === tenantId);
  const stats = candidateStats(all);
  return {
    result: {
      created: sink.created.map(cloneCandidateView),
      updated: sink.updated.map(cloneCandidateView),
      skipped: sink.skipped.slice(0, 100),
      promoted: [],
      counts: {
        created: sink.created.length,
        updated: sink.updated.length,
        skipped: sink.skipped.length,
        promoted: 0,
        conflicts: stats.conflicts,
      },
    },
    pendingIds: [...new Set(sink.pendingIds)],
  };
}
