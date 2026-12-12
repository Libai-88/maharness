/**
 * ui/src/git-api.ts —— 沙箱 git API（从 api.ts 拆出）
 *
 * 只覆盖 status / commit / push 三件事；push 仍需显式 confirm:true。
 */
import { api } from './api';

export interface GitStatus {
  repo: boolean;
  branch: string;
  ahead: number;
  staged: { path: string; status: string }[];
  changes: { path: string; status: string }[];
}

export const gitApi = {
  status: (session?: string, workspaceId?: string) =>
    api<GitStatus>(
      `/api/git/status${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
    ),
  commit: (message: string, session?: string, workspaceId?: string) =>
    api<{ ok: boolean }>(
      `/api/git/commit${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
      { method: 'POST', body: JSON.stringify({ message }) },
    ),
  // 服务端契约：push 改变远端共享状态，要求显式 confirm:true 确认（不传必 400）
  push: (session?: string, workspaceId?: string) =>
    api<{ ok: boolean }>(
      `/api/git/push${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
      { method: 'POST', body: JSON.stringify({ confirm: true }) },
    ),
};
