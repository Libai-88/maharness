/** 从原模块外迁的类型与常量声明（纯类型/数据模块，Wave 6.6 复杂度治理）。 */

type ReviewStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'insufficient_evidence';

type ReviewPath = 'fast' | 'focused';

type ReviewVerdict = 'positive' | 'neutral' | 'negative' | 'insufficient_evidence';

type FindingStatus = 'new' | 'triaged' | 'reproduced' | 'fixing' | 'verifying' | 'closed' | 'wont_fix' | 'reopened';

type FindingSeverity = 'P0' | 'P1' | 'P2' | 'P3';

interface FactAnomaly {
  code: string;
  severity: FindingSeverity;
  summary: string;
  evidenceRefs: string[];
  occurrences: number;
}

interface FactRun {
  id: string;
  status: string;
  goal: string;
  verified: boolean | null;
  durationMs: number;
  modelCalls: number;
  modelInputTokens: number;
  modelOutputTokens: number;
  modelCostUsd: number;
  modelFailures: number;
  modelPurposes: string[];
  toolCalls: number;
  failedTools: number;
  duplicateTools: number;
  toolVersions: string[];
  recoveries: number;
  approvalWaits: number;
  artifacts: number;
  invalidArtifacts: number;
  capabilities: string[];
  conflicts: number;
}

interface FactLedger {
  schemaVersion: 1;
  rubricVersion: string;
  tenantId: string;
  providerId: string;
  model: string;
  runIds: string[];
  generatedAt: number;
  runs: FactRun[];
  totals: {
    durationMs: number;
    modelCalls: number;
    modelInputTokens: number;
    modelOutputTokens: number;
    modelCostUsd: number;
    modelFailures: number;
    toolCalls: number;
    failedTools: number;
    duplicateTools: number;
    recoveries: number;
    approvalWaits: number;
    artifacts: number;
    invalidArtifacts: number;
  };
  gates: {
    allTerminal: boolean;
    noFalseSuccess: boolean;
    noUnknownSideEffects: boolean;
    noUnauthorizedSideEffects: boolean;
    artifactsParsable: boolean;
  };
  anomalies: FactAnomaly[];
  omittedRuns?: number;
  truncated?: boolean;
}

interface ReviewEvidenceRef {
  id: string;
  kind: 'goal' | 'answer' | 'verification' | 'capability' | 'rule' | 'event' | 'tool' | 'artifact' | 'model' | 'evidence';
  runId: string;
  label: string;
  reason?: string;
  size?: number;
  resultRef?: string;
  truncated?: boolean;
}

interface EvidenceSlice {
  ref: string;
  label: string;
  text: string;
  hash: string;
  tokens: number;
}

interface EvidenceRequest {
  evidenceRefs: string[];
  evidenceGaps: string[];
  hypotheses: string[];
}

interface ReviewDimensionScore {
  id: string;
  score: 1 | 2 | 3 | 4 | 5 | null;
  reason: string;
  evidenceRefs: string[];
}

interface ReviewObservation {
  kind: 'positive' | 'friction';
  summary: string;
  cost?: string;
  evidenceRefs: string[];
}

interface ReviewSuggestion {
  id: string;
  title: string;
  detail: string;
  category:
    | 'capability'
    | 'tool-contract'
    | 'result-feedback'
    | 'state'
    | 'recovery'
    | 'context'
    | 'authorization'
    | 'performance'
    | 'artifact'
    | 'organization';
  impact: 'high' | 'medium' | 'low';
  confidence: number;
  evidenceRefs: string[];
  adoptedFindingId?: string;
}

interface ReviewBudget {
  inputTokenLimit: number;
  outputTokenLimit: number;
  totalTokenLimit: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costSource: 'configured' | 'catalog' | 'free' | 'unknown';
}

interface AIUserReview {
  id: string;
  tenantId: string;
  requestKey?: string;
  requestFingerprint?: string;
  scope: 'run' | 'multi_run';
  sourceRunIds: string[];
  status: ReviewStatus;
  path: ReviewPath;
  providerId: string;
  model: string;
  originalProviderId: string;
  originalModel: string;
  crossModel: boolean;
  rubricVersion: string;
  rubricHash?: string;
  evaluationVersion?: number;
  evaluationHash?: string;
  evaluationPolicy?: import('../services/experience/evaluation').ReviewEvaluationPolicy;
  verdict: ReviewVerdict;
  dimensions: ReviewDimensionScore[];
  observations: ReviewObservation[];
  suggestions: ReviewSuggestion[];
  reuseIntent: 1 | 2 | 3 | 4 | 5 | null;
  confidence: number;
  evidenceGaps: string[];
  selfEvaluationBias?: { detected: boolean; reason: string };
  facts: FactLedger;
  evidenceIndex: ReviewEvidenceRef[];
  evidence: EvidenceSlice[];
  budget: ReviewBudget;
  calls: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

interface ExperienceFinding {
  id: string;
  tenantId: string;
  reviewId: string;
  reviewIds?: string[];
  suggestionId: string;
  fingerprint: string;
  title: string;
  detail: string;
  category: ReviewSuggestion['category'];
  severity: FindingSeverity;
  status: FindingStatus;
  evidenceRefs: string[];
  sourceRunIds: string[];
  occurrences?: number;
  regressionId?: string;
  evolutionProposalId?: string;
  evolutionSubmittedAt?: number;
  statusNote?: string;
  createdAt: number;
  updatedAt: number;
}

interface ReviewAudit {
  id: string;
  tenantId: string;
  reviewId: string;
  source: 'ai' | 'human';
  kind: 'independent_review' | 'calibration';
  providerId: string;
  model: string;
  verdict: 'agree' | 'disagree' | 'inconclusive';
  summary: string;
  correctedEvidenceRefs: string[];
  dimensions?: ReviewDimensionScore[];
  confidence?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  createdAt: number;
}

interface AIUserReviewRequest {
  runIds: string[];
  providerId?: string;
  model?: string;
  requestKey?: string;
}

interface AIUserReviewEstimate {
  providerId: string;
  model: string;
  originalProviderId: string;
  originalModel: string;
  crossModel: boolean;
  available: boolean;
  requiresExplicitModel: boolean;
  scope: 'run' | 'multi_run';
  path: ReviewPath;
  evaluationVersion: number;
  evaluationHash: string;
  inputTokenLimit: number;
  outputTokenLimit: number;
  totalTokenLimit: number;
  estimatedCostUsd: number | null;
  costSource: ReviewBudget['costSource'];
  runCount: number;
}

interface AIUserReviewSummary {
  undecidedFindings: number;
  openFindings: number;
  adoptedFindings: number;
  reviewCount: number;
  negativeReviews: number;
  averageScore: number | null;
  reviewCostUsd: number;
  recentReviews: AIUserReview[];
}

interface ExperienceRegressionCase {
  id: string;
  tenantId: string;
  findingId: string;
  sourceRunIds: string[];
  objective: string;
  expected: string;
  evidenceRefs: string[];
  status: 'ready' | 'running' | 'passed' | 'failed';
  verificationRunId?: string;
  resultSummary?: string;
  completedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type {
  ReviewStatus,
  ReviewPath,
  ReviewVerdict,
  FindingStatus,
  FindingSeverity,
  FactAnomaly,
  FactRun,
  FactLedger,
  ReviewEvidenceRef,
  EvidenceSlice,
  EvidenceRequest,
  ReviewDimensionScore,
  ReviewObservation,
  ReviewSuggestion,
  ReviewBudget,
  AIUserReview,
  ExperienceFinding,
  ReviewAudit,
  AIUserReviewRequest,
  AIUserReviewEstimate,
  AIUserReviewSummary,
  ExperienceRegressionCase,
};
