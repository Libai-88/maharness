// ui/src/memory-api.ts —— 长期记忆管理面 API 客户端。
import { api } from './api';
import type {
  MemoryBlockDeleteResponse,
  MemoryBlockSaveResponse,
  MemoryBlocksResponse,
  MemoryCleanupResponse,
  MemoryDeleteResponse,
  MemoryFactFilterWire,
  MemoryFactMutationResponse,
  MemoryListResponse,
  MemorySourceWire,
} from './generated/contracts';

export interface MemoryListParams {
  q?: string;
  filter?: MemoryFactFilterWire;
}

export interface MemoryFactCreateInput {
  text: string;
  confidence?: number;
  expiresAt?: number;
  pinned?: boolean;
  conflictsWith?: string[];
  source?: MemorySourceWire;
}

export interface MemoryFactPatchInput {
  text?: string;
  confidence?: number;
  expiresAt?: number | null;
  pinned?: boolean;
  conflictsWith?: string[];
  restore?: boolean;
}

export const memoryApi = {
  list: (params: MemoryListParams = {}) => {
    const search = new URLSearchParams();
    if (params.q?.trim()) search.set('q', params.q.trim());
    if (params.filter && params.filter !== 'all') search.set('filter', params.filter);
    const query = search.toString();
    return api<MemoryListResponse>(query ? `/api/memory?${query}` : '/api/memory');
  },
  listBlocks: () => api<MemoryBlocksResponse>('/api/memory/blocks'),
  create: (input: MemoryFactCreateInput) =>
    api<MemoryFactMutationResponse>('/api/memory/facts', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, patch: MemoryFactPatchInput) =>
    api<MemoryFactMutationResponse>(`/api/memory/facts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  revoke: (id: string) => api<MemoryFactMutationResponse>(`/api/memory/facts/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  restore: (id: string) => api<MemoryFactMutationResponse>(`/api/memory/facts/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  remove: (id: string) => api<MemoryDeleteResponse>(`/api/memory/facts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  cleanup: (mode: 'expired' | 'revoked' | 'both' = 'both') =>
    api<MemoryCleanupResponse>('/api/memory/cleanup', { method: 'POST', body: JSON.stringify({ mode }) }),
  saveBlock: (name: string, content: string) =>
    api<MemoryBlockSaveResponse>(`/api/memory/blocks/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  deleteBlock: (name: string) => api<MemoryBlockDeleteResponse>(`/api/memory/blocks/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};
