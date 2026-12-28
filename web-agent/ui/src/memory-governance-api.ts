// ui/src/memory-governance-api.ts —— 记忆治理、候选队列、遗忘队列与本地 embedding 配置客户端。
import { api } from './api';
import type {
  MemoryCandidateAnalyzeResponseWire,
  MemoryBenchmarkReportWire,
  MemoryCandidateKindWire,
  MemoryCandidateListWire,
  MemoryCandidateStatusWire,
  MemoryEmbeddingTestResultWire,
  MemoryEmbeddingViewWire,
  MemoryExtractResultWire,
  MemoryExtractionModeWire,
  MemoryForgetActionResponseWire,
  MemoryForgetKeepResponseWire,
  MemoryForgetQueueListWire,
  MemoryForgetScanResponseWire,
  MemoryGovernanceOverviewWire,
  MemoryGovernancePolicyWire,
  MemoryPolicyResponseWire,
  MemoryPromotionResultWire,
} from './generated/contracts';

export interface MemoryCandidateListParams {
  status?: MemoryCandidateStatusWire | 'all';
  kind?: MemoryCandidateKindWire;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface MemoryExtractRequest {
  text?: string;
  messages?: { role?: string; content?: string; id?: string }[];
  sessionId?: string;
  runId?: string;
  autoPromote?: boolean;
  mode?: MemoryExtractionModeWire;
}

export interface MemoryPromoteInput {
  pinned?: boolean;
  confidence?: number;
  expiresAt?: number;
}

export interface MemoryForgetScanInput {
  staleDays?: number;
  lowConfidence?: number;
  includeExpired?: boolean;
}

export interface MemoryKeepInput {
  snoozeDays?: number;
}

export interface MemoryEmbeddingPatchInput {
  enabled?: boolean;
  baseUrl?: string;
  model?: string;
  apiKeyEnv?: string;
  apiKeyRef?: string;
  /** 仅随请求提交一次，服务端写入本机加密保管库，不写入记忆配置文件，也不回显。 */
  apiKey?: string;
  clearApiKey?: boolean;
  timeoutMs?: number;
  dimensions?: number;
  batchSize?: number;
  maxTokensPerMonth?: number;
  maxCostPerMonthUsd?: number;
  pricePerMillionTokens?: number;
}

function candidateQuery(params: MemoryCandidateListParams): string {
  const search = new URLSearchParams();
  if (params.status && params.status !== 'all') search.set('status', params.status);
  if (params.kind) search.set('kind', params.kind);
  if (params.q?.trim()) search.set('q', params.q.trim());
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.offset !== undefined) search.set('offset', String(params.offset));
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const memoryGovernanceApi = {
  overview: () => api<MemoryGovernanceOverviewWire>('/api/memory/governance'),
  listCandidates: (params: MemoryCandidateListParams = {}) =>
    api<MemoryCandidateListWire>(`/api/memory/candidates${candidateQuery(params)}`),
  extract: (input: MemoryExtractRequest) =>
    api<MemoryExtractResultWire>('/api/memory/extract', { method: 'POST', body: JSON.stringify(input) }),
  analyzeCandidates: () => api<MemoryCandidateAnalyzeResponseWire>('/api/memory/candidates/analyze', { method: 'POST', body: '{}' }),
  promote: (id: string, input: MemoryPromoteInput = {}) =>
    api<MemoryPromotionResultWire>(`/api/memory/candidates/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  reject: (id: string, reason?: string) =>
    api<{ candidate: MemoryCandidateListWire['candidates'][number]; stats: MemoryCandidateListWire['stats'] }>(
      `/api/memory/candidates/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) },
    ),
  listForgetQueue: () => api<MemoryForgetQueueListWire>('/api/memory/forget-queue'),
  scanForgetQueue: (input: MemoryForgetScanInput = {}) =>
    api<MemoryForgetScanResponseWire>('/api/memory/forget-queue/scan', { method: 'POST', body: JSON.stringify(input) }),
  keepForgetItem: (id: string, input: MemoryKeepInput = {}) =>
    api<MemoryForgetKeepResponseWire>(`/api/memory/forget-queue/${encodeURIComponent(id)}/keep`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  forgetItem: (id: string) =>
    api<MemoryForgetActionResponseWire>(`/api/memory/forget-queue/${encodeURIComponent(id)}/forget`, {
      method: 'POST',
      body: '{}',
    }),
  getEmbedding: () => api<MemoryEmbeddingViewWire>('/api/memory/embedding'),
  updateEmbedding: (patch: MemoryEmbeddingPatchInput) =>
    api<MemoryEmbeddingViewWire>('/api/memory/embedding', { method: 'PATCH', body: JSON.stringify(patch) }),
  testEmbedding: (patch: MemoryEmbeddingPatchInput = {}) =>
    api<MemoryEmbeddingTestResultWire>('/api/memory/embedding/test', { method: 'POST', body: JSON.stringify(patch) }),
  updatePolicy: (patch: Partial<MemoryGovernancePolicyWire>) =>
    api<MemoryPolicyResponseWire>('/api/memory/governance/policy', { method: 'PATCH', body: JSON.stringify(patch) }),
  runBenchmark: (mode: 'rule' | 'llm' = 'rule') =>
    api<MemoryBenchmarkReportWire>('/api/memory/extract/benchmark', { method: 'POST', body: JSON.stringify({ mode }) }),
};
