import type { MemorySource } from './schema';
import type { MemoryEmbeddingView } from './embedding-types';
import type { MemoryExtractionMode, MemoryExtractorMethod } from './extract-types';
import type { MemoryForgetItem } from './forget-types';

export type MemoryCandidateStatus = 'pending' | 'promoted' | 'rejected' | 'duplicate' | 'expired';
export type MemoryCandidateKind = 'preference' | 'constraint' | 'decision' | 'identity' | 'fact' | 'lesson' | 'other';

export interface MemoryCandidateConflict {
  factId: string;
  score: number;
  reason: 'negation' | 'antonym' | 'value_mismatch' | 'multi_hop';
  path?: string[];
  hops?: number;
}

export interface MemoryCandidate {
  id: string;
  tenantId: string;
  text: string;
  normalizedKey: string;
  kind: MemoryCandidateKind;
  source: MemorySource;
  confidence: number;
  score: number;
  status: MemoryCandidateStatus;
  statusReason?: string;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  seenCount: number;
  origin: { sessionId?: string; runId?: string; messageId?: string; excerpt?: string };
  originFingerprints: string[];
  promotedFactId?: string;
  duplicateOf?: string;
  conflictsWith: MemoryCandidateConflict[];
  extractor?: MemoryExtractorMethod;
  evidenceQuote?: string;
  extractorModel?: string;
}

export interface MemoryCandidateQuery {
  status?: MemoryCandidateStatus | 'all';
  kind?: MemoryCandidateKind;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface MemoryCandidateStats {
  total: number;
  pending: number;
  promoted: number;
  rejected: number;
  duplicate: number;
  expired: number;
  conflicts: number;
}

export interface MemoryCandidateListResult {
  candidates: MemoryCandidate[];
  total: number;
  stats: MemoryCandidateStats;
}

export interface MemoryExtractInput {
  messages?: { role?: string; content?: string; id?: string }[];
  text?: string;
  sessionId?: string;
  runId?: string;
  autoPromote?: boolean;
}

export interface MemoryExtractResult {
  created: MemoryCandidate[];
  updated: MemoryCandidate[];
  skipped: { reason: string; excerpt?: string }[];
  promoted: MemoryPromotionResult[];
  counts: { created: number; updated: number; skipped: number; promoted: number; conflicts: number };
  extraction: {
    mode: MemoryExtractionMode;
    llmCandidates: number;
    ruleCandidates: number;
    fallbackCandidates: number;
    error?: string;
  };
}

export interface MemoryPromotionResult {
  outcome: 'promoted' | 'duplicate' | 'conflict';
  candidate: MemoryCandidate;
  factId?: string;
  conflicts: MemoryCandidateConflict[];
}

export interface MemoryGovernancePolicy {
  autoExtract: boolean;
  autoPromote: boolean;
  /** 抽取模式：rule 纯规则零模型成本；auto 有模型时 LLM 否则规则；llm 优先 LLM 失败降级规则。 */
  extractMode: MemoryExtractionMode;
  promoteThreshold: number;
  dedupeThreshold: number;
  conflictThreshold: number;
  staleDays: number;
  lowConfidence: number;
  candidateTtlDays: number;
}

export interface MemoryGovernanceOverview {
  candidates: {
    items: MemoryCandidate[];
    total: number;
    stats: MemoryCandidateStats;
  };
  forget: {
    items: MemoryForgetItem[];
    total: number;
    stats: { pending: number; kept: number; forgotten: number };
  };
  embedding: MemoryEmbeddingView;
  policy: MemoryGovernancePolicy;
  totals: { pendingCandidates: number; pendingForget: number; conflicts: number };
}
