// ui/src/mcp-admin-api.ts —— MCP 管理面板 API 客户端（服务器策略/重连/工具矩阵/Prompt 模板库）
import { api } from './http';

export interface McpReconnectConfig {
  auto: boolean;
  maxAttempts: number;
  backoffMs: number;
  maxBackoffMs: number;
}

export interface McpToolState {
  name: string;
  exposedName: string;
  enabled: boolean;
  approval: boolean;
  readOnly?: boolean;
  parallelSafe?: boolean;
  policySource?: string;
  reason?: string;
}

export interface McpToolPolicy {
  enabled?: boolean;
  approval?: boolean;
  parallel?: boolean;
  reason?: string;
}

export interface McpServerAdminItem {
  name: string;
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  approval: boolean;
  parallelReadOnly?: boolean;
  prompts: string[];
  toolsAllowlist?: string[];
  toolPolicies: Record<string, McpToolPolicy>;
  toolStates: McpToolState[];
  state: 'connected' | 'connecting' | 'error' | 'auth-required' | 'disabled' | string;
  toolCount: number;
  error?: string;
  reconnect: McpReconnectConfig;
  autoRetry?: { attempts: number; nextRetryAt: number; exhausted: boolean };
}

export interface McpPromptDef {
  name: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}

export interface McpPromptContent {
  description?: string;
  messages: { role: string; content: { type: string; text?: string } }[];
}

export interface PromptTemplateArg {
  name: string;
  description?: string;
  default?: string;
  required: boolean;
}

export interface PromptTemplate {
  id: string;
  title: string;
  description: string;
  content: string;
  tags: string[];
  arguments: PromptTemplateArg[];
  favorite: boolean;
  useCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PromptTemplateExportBundle {
  kind: 'maharness.mcp-prompt-templates';
  version: 1;
  exportedAt: number;
  templates: PromptTemplate[];
}

const serverPath = (name: string) => `/api/mcp/servers/${encodeURIComponent(name)}`;
const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const mcpAdminApi = {
  listServers: () => api<{ servers: McpServerAdminItem[] }>('/api/mcp/servers'),
  setToolPolicy: (name: string, input: { tool: string; enabled?: boolean; approval?: boolean; parallel?: boolean; clear?: boolean }) =>
    post<{ server: McpServerAdminItem }>(`${serverPath(name)}/tool-policy`, input),
  updateServerPolicy: (
    name: string,
    input: { approval?: boolean; parallelReadOnly?: boolean; prompts?: string[]; reconnect?: Partial<McpReconnectConfig> },
  ) => post<{ server: McpServerAdminItem }>(`${serverPath(name)}/policy`, input),
  reconnect: (name: string) => post<{ ok: boolean; error?: string; server: McpServerAdminItem }>(`${serverPath(name)}/reconnect`),
  resetRetry: (name: string) => post<{ server: McpServerAdminItem }>(`${serverPath(name)}/reset-retry`),
  listPrompts: (name: string) => api<{ prompts: McpPromptDef[]; error?: string }>(`${serverPath(name)}/prompts`),
  getPrompt: (name: string, promptName: string, args: Record<string, string>) =>
    post<McpPromptContent & { notice?: string }>(`${serverPath(name)}/prompts/get`, { name: promptName, args }),

  listTemplates: () => api<{ templates: PromptTemplate[] }>('/api/mcp/prompt-templates'),
  createTemplate: (input: Partial<PromptTemplate>) => post<{ template: PromptTemplate }>('/api/mcp/prompt-templates', input),
  updateTemplate: (id: string, input: Partial<PromptTemplate>) =>
    api<{ template: PromptTemplate }>(`/api/mcp/prompt-templates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  deleteTemplate: (id: string) =>
    api<{ removed: boolean }>(`/api/mcp/prompt-templates/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' }),
  renderTemplate: (id: string, vars: Record<string, string>) =>
    post<{ text: string; missing: string[] }>('/api/mcp/prompt-templates/render', { id, vars }),
  exportTemplates: () => post<PromptTemplateExportBundle>('/api/mcp/prompt-templates/export'),
  importTemplates: (bundle: unknown, strategy: 'skip' | 'overwrite' | 'rename') =>
    post<{ stats: { added: number; overwritten: number; skipped: number; renamed: number } }>('/api/mcp/prompt-templates/import', {
      bundle,
      strategy,
    }),
};
