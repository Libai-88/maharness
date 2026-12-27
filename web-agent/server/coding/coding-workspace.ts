// server/coding/coding-workspace.ts —— 解析并校验 CodingSession 使用已登记的本地工作区。
import { existsSync, statSync } from 'node:fs';
import type { Store } from '../db';
import { assessWorkspaceRoot, workspaceRealPath } from '../workspace-path';
import { CodingError } from './errors';
import { textField } from './coding-actions';

export interface ResolvedWorkspace {
  id?: string;
  path: string;
  name: string;
}

export function resolveCodingWorkspace(store: Store, input: { workspaceId?: string; workspacePath?: string }): ResolvedWorkspace {
  const workspaces = store.listWorkspaces();
  const byId = textField(input.workspaceId);
  const byPath = textField(input.workspacePath);
  let match = byId ? workspaces.find((item) => item.id === byId) : undefined;
  if (!match && byPath) {
    const real = workspaceRealPath(byPath);
    match = workspaces.find((item) => workspaceRealPath(item.path) === real);
  }
  if (!match) throw new CodingError(400, 'WORKSPACE_NOT_REGISTERED', '请先登记并选择一个已保存的工作区');
  const real = workspaceRealPath(match.path);
  const verdict = assessWorkspaceRoot(real);
  if (!verdict.ok) throw new CodingError(400, 'UNSAFE_WORKSPACE', verdict.message ?? '工作区路径不安全');
  if (!existsSync(real) || !statSync(real).isDirectory()) throw new CodingError(400, 'WORKSPACE_MISSING', '工作区目录不存在');
  return { id: match.id, path: real, name: match.name || real };
}
