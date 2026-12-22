export interface ProposalMeta {
  id: string;
  tenantId?: string;
  name: string;
  description: string;
  reason: string;
  signals: string[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: number;
  updatedAt: number;
  seen: number;
  question?: string;
  evidence?: string;
}

export interface ToolStat {
  calls: number;
  fails: number;
  lastFailTs: number;
}

export interface EvolveState {
  toolStats: Record<string, ToolStat>;
  questions: { text: string; ts: number }[];
}

export interface FindingInput {
  name: string;
  description: string;
  reason: string;
  findingId: string;
  severity: string;
  evidenceRefs: string[];
  sourceRunIds: string[];
  regressionId?: string;
  verification?: {
    status: 'verified' | 'review-only';
    runId?: string;
    signature?: string;
    checkedAt: number;
    evidenceRefs?: string[];
  };
}

export interface UpsertInput {
  signals: string[];
  name: string;
  description: string;
  reason: string;
  body: string;
  question: string;
  evidence?: string;
  tenantId?: string;
}

export interface RunSignal {
  signals: string[];
  name: string;
  description: string;
  reason: string;
}
