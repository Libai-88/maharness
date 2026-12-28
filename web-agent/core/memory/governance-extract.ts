import { createHash, randomUUID } from 'node:crypto';
import { candidateStats, cloneCandidateView, enforceCandidateCap, expireStaleCandidates } from './candidate-utils';
import type { ParsedExtractInput, ParsedExtractMessage } from './governance-input';
import type { MemoryExtractionMode, MemoryExtractorMethod } from './extract-types';
import type { MemoryCandidate, MemoryExtractResult } from './governance-types';
import { extractMemoryCandidatesFromText, normalizeMemoryKey, type ExtractedMemory } from './extract-rules';
import { extractWithLlm, type MemoryLlmComplete } from './llm-extract';
import { detectSemanticConflicts } from './semantic-conflicts';
import { isFactActive } from './schema';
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

interface MetaItem extends ExtractedMemory {
  extractor: MemoryExtractorMethod;
  evidenceQuote?: string;
  extractorModel?: string;
}

interface PreparedMessage {
  message: ParsedExtractMessage;
  items: MetaItem[];
  skipped: MemoryExtractResult['skipped'];
  fallback: boolean;
  error?: string;
  unavailable?: boolean;
}

export interface PreparedExtraction {
  mode: MemoryExtractionMode;
  messages: PreparedMessage[];
  llmCandidates: number;
  ruleCandidates: number;
  fallbackCandidates: number;
  error?: string;
}

export interface ExtractPrepareOptions {
  mode?: MemoryExtractionMode;
  llm?: MemoryLlmComplete;
  timeoutMs?: number;
}

const MAX_LLM_MESSAGES = 12;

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

function mergeIntoExisting(candidate: MemoryCandidate, item: MetaItem, fingerprint: string, now: number): 'updated' | 'skipped' {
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
  if (item.extractor === 'llm') {
    candidate.extractor = 'llm';
    if (item.evidenceQuote) candidate.evidenceQuote = item.evidenceQuote;
    if (item.extractorModel) candidate.extractorModel = item.extractorModel;
  } else if (!candidate.extractor) {
    candidate.extractor = item.extractor;
  }
  return 'updated';
}

function newCandidate(
  tenantId: string,
  item: MetaItem,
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
    extractor: item.extractor,
    ...(item.evidenceQuote ? { evidenceQuote: item.evidenceQuote } : {}),
    ...(item.extractorModel ? { extractorModel: item.extractorModel } : {}),
  };
}

function mergeExisting(
  runtime: MemoryRuntime,
  tenantId: string,
  existing: MemoryCandidate,
  item: MetaItem,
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
  item: MetaItem,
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

function rulePrepared(message: ParsedExtractMessage, extractor: MemoryExtractorMethod, unavailable = false): PreparedMessage {
  const scan = extractMemoryCandidatesFromText(message.content);
  return {
    message,
    items: scan.items.map((item) => ({ ...item, extractor })),
    skipped: scan.skipped,
    fallback: extractor === 'rule-fallback',
    ...(unavailable ? { unavailable: true } : {}),
  };
}

async function llmPrepared(
  message: ParsedExtractMessage,
  existingFacts: string[],
  llm: MemoryLlmComplete,
  timeoutMs: number,
): Promise<PreparedMessage> {
  const outcome = await extractWithLlm({ content: message.content, existingFacts, complete: llm, timeoutMs });
  if (outcome.ok) {
    return {
      message,
      items: outcome.items.map((item) => ({
        text: item.text,
        kind: item.kind,
        source: 'user',
        score: item.score,
        confidence: item.confidence,
        extractor: 'llm',
        evidenceQuote: item.quote,
        ...(outcome.model ? { extractorModel: outcome.model } : {}),
      })),
      skipped: outcome.skipped,
      fallback: false,
    };
  }
  const fallback = rulePrepared(message, 'rule-fallback');
  fallback.error = outcome.error;
  return fallback;
}

async function prepareMessage(
  message: ParsedExtractMessage,
  mode: MemoryExtractionMode,
  llm: MemoryLlmComplete | undefined,
  existingFacts: string[],
  timeoutMs: number,
  allowLlm: boolean,
): Promise<PreparedMessage> {
  if (mode === 'rule') return rulePrepared(message, 'rule');
  const llmRequired = mode === 'llm';
  if (!llm || !allowLlm) {
    const prepared = rulePrepared(message, llmRequired ? 'rule-fallback' : 'rule', llmRequired && !llm);
    if (llmRequired && !llm) prepared.error = '未配置可用的对话模型';
    return prepared;
  }
  return llmPrepared(message, existingFacts, llm, timeoutMs);
}

function extractionStats(
  prepared: PreparedMessage[],
): Pick<PreparedExtraction, 'llmCandidates' | 'ruleCandidates' | 'fallbackCandidates' | 'error'> {
  let llmCandidates = 0;
  let ruleCandidates = 0;
  let fallbackCandidates = 0;
  let error: string | undefined;
  for (const entry of prepared) {
    for (const item of entry.items) {
      if (item.extractor === 'llm') llmCandidates += 1;
      else if (item.extractor === 'rule-fallback') fallbackCandidates += 1;
      else ruleCandidates += 1;
    }
    if (!error && entry.error) error = entry.error.slice(0, 120);
  }
  return { llmCandidates, ruleCandidates, fallbackCandidates, ...(error ? { error } : {}) };
}

/** 异步准备阶段：LLM 调用在事务外完成，任何失败降级规则；返回可在事务内应用的结构化结果。 */
export async function prepareExtraction(
  runtime: MemoryRuntime,
  tenantId: string,
  input: ParsedExtractInput,
  now: number,
  options: ExtractPrepareOptions = {},
): Promise<PreparedExtraction> {
  const mode = options.mode ?? input.mode ?? runtime.policy.extractMode;
  const existingFacts = runtime.facts
    .filter((fact) => fact.tenantId === tenantId && isFactActive(fact, now))
    .slice(-20)
    .map((fact) => fact.text);
  const messages: PreparedMessage[] = [];
  for (const [index, message] of input.messages.entries()) {
    const entry = await prepareMessage(message, mode, options.llm, existingFacts, options.timeoutMs ?? 15_000, index < MAX_LLM_MESSAGES);
    messages.push(entry);
  }
  return { mode, messages, ...extractionStats(messages) };
}

function pushEmptySkipped(entry: PreparedMessage, sink: ExtractSink): void {
  const sensitive = entry.skipped.find((item) => item.reason === 'sensitive');
  if (sensitive) {
    sink.skipped.push(sensitive);
    return;
  }
  if (entry.error) sink.skipped.push({ reason: entry.fallback ? 'llm_fallback' : 'llm_error', excerpt: entry.error.slice(0, 80) });
  if (entry.unavailable) sink.skipped.push({ reason: 'llm_unavailable', excerpt: entry.error?.slice(0, 80) ?? '未配置可用的对话模型' });
  if (!sensitive && !entry.error && !entry.unavailable) {
    const notice = entry.skipped.find((item) => item.reason.startsWith('llm_'));
    sink.skipped.push(notice ?? { reason: 'no-signal', excerpt: entry.message.content.slice(0, 80) });
  }
}

function applyPreparedMessages(
  runtime: MemoryRuntime,
  tenantId: string,
  input: ParsedExtractInput,
  prepared: PreparedMessage[],
  cursor: ExtractCursor,
  sink: ExtractSink,
): void {
  for (const entry of prepared) {
    if (entry.items.length === 0) {
      pushEmptySkipped(entry, sink);
      continue;
    }
    for (const skipped of entry.skipped.slice(0, 10)) sink.skipped.push(skipped);
    const fingerprint = fingerprintOf(cursor.sessionId, cursor.runId, entry.message.id ?? '', entry.message.content);
    for (const item of entry.items) processItem(runtime, tenantId, item, entry.message, input, fingerprint, cursor, sink);
  }
}

export interface ExtractSyncResult {
  result: MemoryExtractResult;
  pendingIds: string[];
}

/** 在事务内应用已准备好的抽取结果（LLM 调用已在事务外完成）。 */
export function applyPreparedExtraction(
  runtime: MemoryRuntime,
  tenantId: string,
  input: ParsedExtractInput,
  prepared: PreparedExtraction,
  now: number,
): ExtractSyncResult {
  expireStaleCandidates(runtime, tenantId, runtime.policy.candidateTtlDays, now);
  const sink: ExtractSink = { created: [], updated: [], skipped: [], pendingIds: [] };
  const cursor: ExtractCursor = { sessionId: input.sessionId ?? '', runId: input.runId ?? '', now };
  applyPreparedMessages(runtime, tenantId, input, prepared.messages, cursor, sink);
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
      extraction: {
        mode: prepared.mode,
        llmCandidates: prepared.llmCandidates,
        ruleCandidates: prepared.ruleCandidates,
        fallbackCandidates: prepared.fallbackCandidates,
        ...(prepared.error ? { error: prepared.error } : {}),
      },
    },
    pendingIds: [...new Set(sink.pendingIds)],
  };
}

function rulePreparedExtraction(input: ParsedExtractInput): PreparedExtraction {
  const messages = input.messages.map((message) => rulePrepared(message, 'rule'));
  return { mode: 'rule', messages, ...extractionStats(messages) };
}

/** 同步规则抽取（零模型成本）：只产出/更新待审核候选，由调用方包在事务里。 */
export function extractCandidatesSync(runtime: MemoryRuntime, tenantId: string, input: ParsedExtractInput, now: number): ExtractSyncResult {
  return applyPreparedExtraction(runtime, tenantId, input, rulePreparedExtraction(input), now);
}
