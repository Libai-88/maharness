/**
 * ui/src/workspace-api.ts —— 工作区/项目 API（从 api.ts 拆出）
 *
 * 项目选择是独立的一小块契约；拆开后 api.ts 不必为格式化后的长行继续膨胀。
 * 运行时通过 api() 的具名导出调用，不存在初始化顺序问题。
 */
import { api } from './http';
import type { WorkspaceInfo } from './workspace-types';

export const workspacesApi = {
  folders: (path?: string, includeHidden = false) =>
    api<{ path: string; parent: string; folders: { name: string; path: string }[]; selectable: boolean }>('/api/workspaces/folders', {
      method: 'POST',
      body: JSON.stringify({ path, includeHidden }),
    }),
  list: () => api<WorkspaceInfo[]>('/api/workspaces'),
  add: (path: string, name?: string) => api<WorkspaceInfo>('/api/workspaces', { method: 'POST', body: JSON.stringify({ path, name }) }),
  remove: (id: string, force = false) =>
    api<{ ok: boolean; unboundSessions: number }>(`/api/workspaces/${id}${force ? '?force=1' : ''}`, { method: 'DELETE' }),
  switchTo: (path: string) =>
    api<{ ok: boolean; current: string }>('/api/workspaces/switch', { method: 'POST', body: JSON.stringify({ path }) }),
};
