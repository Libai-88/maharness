// ui/src/coding-ops-api.ts —— CodingSession 冲突人工解决、PR 状态同步与批量操作 API 客户端。
import { api } from './api';
import type { CodingSessionWire } from './generated/contracts';

export type ConflictSegmentWire = { type: 'text'; text: string } | { type: 'conflict'; ours: string; theirs: string; base?: string };

export interface ConflictFileWire {
  path: string;
  binary: boolean;
  oursMissing?: boolean;
  theirsMissing?: boolean;
  baseMissing?: boolean;
  segments?: ConflictSegmentWire[];
}

export interface BlockResolutionWire {
  path: string;
  content?: string;
  blockChoices?: Array<'ours' | 'theirs' | 'both'>;
}

export interface ConflictStartResponse {
  session: CodingSessionWire;
  merging: boolean;
  cleanMerge: boolean;
  baseBranch: string;
  conflicts: ConflictFileWire[];
  headSha?: string;
}

export interface ConflictDetailResponse {
  session: CodingSessionWire;
  merging: boolean;
  conflicts: ConflictFileWire[];
}

export interface ConflictResolveResponse {
  session: CodingSessionWire;
  finished: boolean;
  remaining: string[];
  headSha?: string;
}

export interface PullRequestStatusWire {
  found: boolean;
  number?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  merged?: boolean;
  mergeable?: boolean | null;
  mergeableState?: string;
  url?: string;
  headSha?: string;
  baseRef?: string;
}

export interface BatchCodingResultItem {
  id: string;
  ok: boolean;
  cardId?: string;
  session?: CodingSessionWire;
  error?: string;
  code?: string;
}

export interface BatchCodingResponse {
  results: BatchCodingResultItem[];
  succeeded: number;
  failed: number;
}

const base = (id: string) => `/api/coding/sessions/${encodeURIComponent(id)}`;

export const codingOpsApi = {
  getConflicts: (id: string) => api<ConflictDetailResponse>(`${base(id)}/conflicts`),
  startConflicts: (id: string, baseBranch?: string) =>
    api<ConflictStartResponse>(`${base(id)}/conflicts/start`, {
      method: 'POST',
      body: JSON.stringify(baseBranch ? { baseBranch } : {}),
    }),
  resolveConflicts: (id: string, resolutions: BlockResolutionWire[], finish = true) =>
    api<ConflictResolveResponse>(`${base(id)}/conflicts/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolutions, finish }),
    }),
  abortConflicts: (id: string) => api<{ ok: boolean; aborted: boolean }>(`${base(id)}/conflicts/abort`, { method: 'POST', body: '{}' }),
  fetchPrStatus: (id: string, body: { remote?: string; base?: string; tokenRef?: string } = {}) =>
    api<{ pr: PullRequestStatusWire; syncedAt: number }>(`${base(id)}/pr-status`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  batch: (body: { action: 'merge' | 'cleanup'; ids: string[]; baseBranch?: string; confirmBranches?: string[] }) =>
    api<BatchCodingResponse>('/api/coding/sessions/batch', { method: 'POST', body: JSON.stringify(body) }),
};
