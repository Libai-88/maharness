// ui/src/lsp-servers-api.ts —— LSP 服务器配置 / 预设 / 握手测试 API 客户端。
import { api } from './api';
import type {
  LspHandshakeResponse,
  LspServerConfigWire,
  LspServerDeleteResponse,
  LspServerSaveResponse,
  LspServersResponse,
  LspPresetsResponse,
} from './generated/contracts';

export type LspServersListResponse = LspServersResponse & { errors?: string[] };
export type LspServerTestPayload = { name?: string; server?: Omit<LspServerConfigWire, 'name'> };

export const lspServersApi = {
  list: () => api<LspServersListResponse>('/api/lsp/servers'),
  save: (revision: string, servers: LspServerConfigWire[]) =>
    api<LspServerSaveResponse>('/api/lsp/servers', {
      method: 'PUT',
      body: JSON.stringify({ revision, servers }),
    }),
  remove: (name: string, revision: string) =>
    api<LspServerDeleteResponse>(`/api/lsp/servers/${encodeURIComponent(name)}?revision=${encodeURIComponent(revision)}`, {
      method: 'DELETE',
    }),
  presets: () => api<LspPresetsResponse>('/api/lsp/presets'),
  test: (payload: LspServerTestPayload) =>
    api<LspHandshakeResponse>('/api/lsp/servers/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
