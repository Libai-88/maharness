// ui/src/memory-api.ts —— 长期记忆管理面 API 客户端。
import { api } from './api';
import { authHeaders } from './http';
import type {
  MemoryBlockDeleteResponse,
  MemoryBlockSaveResponse,
  MemoryBlocksResponse,
  MemoryCleanupResponse,
  MemoryConflictActionWire,
  MemoryConflictListWire,
  MemoryConflictResolveResponseWire,
  MemoryDeleteResponse,
  MemoryFactFilterWire,
  MemoryFactMutationResponse,
  MemoryImportPlanWire,
  MemoryImportResponseWire,
  MemoryImportStrategyWire,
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

export interface MemoryImportOptionsInput {
  strategy?: MemoryImportStrategyWire;
  resolutions?: Record<string, 'add' | 'skip' | 'replace' | 'merge_into_existing' | 'add_as_copy'>;
}

export interface MemoryConflictResolveInput {
  aId: string;
  bId: string;
  action: MemoryConflictActionWire;
  text?: string;
}

export interface MemoryExportFile {
  filename: string;
  content: string;
  contentType: string;
}

function exportFilename(disposition: string, format: 'json' | 'markdown'): string {
  const match = /filename="([^"]+)"/.exec(disposition);
  if (match?.[1]) return match[1];
  return `maharness-memory-${new Date().toISOString().slice(0, 10)}.${format === 'markdown' ? 'md' : 'json'}`;
}

async function exportFile(format: 'json' | 'markdown'): Promise<MemoryExportFile> {
  const res = await fetch(`/api/memory/export?format=${format}`, { headers: authHeaders('GET') });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw Object.assign(new Error(body?.error ?? `HTTP ${res.status}`), { code: body?.code });
  }
  return {
    filename: exportFilename(res.headers.get('content-disposition') ?? '', format),
    content: await res.text(),
    contentType: res.headers.get('content-type') ?? (format === 'markdown' ? 'text/markdown' : 'application/json'),
  };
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
  exportMemory: (format: 'json' | 'markdown') => exportFile(format),
  previewImport: (content: string, options: MemoryImportOptionsInput = {}) =>
    api<MemoryImportPlanWire>('/api/memory/import/preview', {
      method: 'POST',
      body: JSON.stringify({ ...options, bundle: content }),
    }),
  importMemory: (content: string, options: MemoryImportOptionsInput = {}) =>
    api<MemoryImportResponseWire>('/api/memory/import', {
      method: 'POST',
      body: JSON.stringify({ ...options, bundle: content }),
    }),
  listConflicts: () => api<MemoryConflictListWire>('/api/memory/conflicts'),
  resolveConflict: (input: MemoryConflictResolveInput) =>
    api<MemoryConflictResolveResponseWire>('/api/memory/conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
