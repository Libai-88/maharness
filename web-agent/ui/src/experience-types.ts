import type { RunInfo } from './run-api';
/** 从原模块外迁的类型与常量声明（纯类型/数据模块，Wave 6.6 复杂度治理）。 */

type ExperienceReviewStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'insufficient_evidence';

type ExperienceVerdict = 'positive' | 'neutral' | 'negative' | 'insufficient_evidence';

type FindingStatus = 'new' | 'triaged' | 'reproduced' | 'fixing' | 'verifying' | 'closed' | 'wont_fix' | 'reopened';

type FindingSeverity = 'P0' | 'P1' | 'P2' | 'P3';

interface FactAnomaly {
  code: string;
  severity: FindingSeverity;
  summary: string;
  evidenceRefs: string[];
  occurrences: number;
}

interface FactLedger {
  schemaVersion: 1;
  rubricVersion: string;
  runIds: string[];
  generatedAt: number;
  runs: Array<{
    id: string;
    status: string;
    goal: string;
    verified: boolean | null;
    durationMs: number;
    modelCalls: number;
    modelInputTokens?: number;
    modelOutputTokens?: number;
    modelCostUsd?: number;
    modelFailures?: number;
    modelPurposes?: string[];
    toolCalls: number;
    failedTools: number;
    duplicateTools: number;
    toolVersions?: string[];
    recoveries: number;
    approvalWaits: number;
    artifacts: number;
    invalidArtifacts: number;
    capabilities: string[];
    conflicts: number;
  }>;
  totals: {
    durationMs: number;
    modelCalls: number;
    modelInputTokens?: number;
    modelOutputTokens?: number;
    modelCostUsd?: number;
    modelFailures?: number;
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
  kind: string;
  runId: string;
  label: string;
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
  category: string;
  impact: 'high' | 'medium' | 'low';
  confidence: number;
  evidenceRefs: string[];
  adoptedFindingId?: string;
}

interface AIUserReview {
  id: string;
  tenantId: string;
  scope: 'run' | 'multi_run';
  sourceRunIds: string[];
  status: ExperienceReviewStatus;
  path: 'fast' | 'focused';
  providerId: string;
  model: string;
  originalProviderId: string;
  originalModel: string;
  crossModel: boolean;
  rubricVersion: string;
  evaluationVersion?: number;
  evaluationHash?: string;
  verdict: ExperienceVerdict;
  dimensions: ReviewDimensionScore[];
  observations: ReviewObservation[];
  suggestions: ReviewSuggestion[];
  reuseIntent: number | null;
  confidence: number;
  evidenceGaps: string[];
  selfEvaluationBias?: { detected: boolean; reason: string };
  facts: FactLedger;
  evidenceIndex: ReviewEvidenceRef[];
  evidence: Array<{ ref: string; label: string; text: string; hash: string; tokens: number }>;
  budget: {
    inputTokenLimit: number;
    outputTokenLimit: number;
    totalTokenLimit: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    costSource: string;
  };
  calls: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

interface ExperienceAudit {
  id: string;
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

interface ExperienceFinding {
  id: string;
  reviewId: string;
  reviewIds?: string[];
  suggestionId: string;
  title: string;
  detail: string;
  category: string;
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

interface ExperienceRegressionCase {
  id: string;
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

interface AIUserReviewEstimate {
  providerId: string;
  model: string;
  originalProviderId: string;
  originalModel: string;
  crossModel: boolean;
  available: boolean;
  requiresExplicitModel: boolean;
  scope: 'run' | 'multi_run';
  path: 'fast' | 'focused';
  evaluationVersion: number;
  evaluationHash: string;
  inputTokenLimit: number;
  outputTokenLimit: number;
  totalTokenLimit: number;
  estimatedCostUsd: number | null;
  costSource: string;
  runCount: number;
}

type ExperienceSourceRun = RunInfo;

export type {
  ExperienceReviewStatus,
  ExperienceVerdict,
  FindingStatus,
  FindingSeverity,
  FactAnomaly,
  FactLedger,
  ReviewEvidenceRef,
  ReviewDimensionScore,
  ReviewObservation,
  ReviewSuggestion,
  AIUserReview,
  ExperienceAudit,
  ExperienceFinding,
  ExperienceRegressionCase,
  AIUserReviewEstimate,
  ExperienceSourceRun,
};
