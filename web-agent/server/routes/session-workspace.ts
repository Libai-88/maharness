/**
 * server/routes/session-workspace.ts —— 新会话的工作区解析
 *
 * 从 sessions.ts 的 create handler 拆出：workspaceId 校验、危险根复检、
 * 租户子目录映射集中在一处，避免路由函数继续变长。
 */
import { existsSync, statSync } from 'node:fs';
import type { RouteDeps } from './shared';
import { tenantSandboxRoot } from '../tenant-workspace';
import { isSafeWorkspaceRoot } from './workspaces';

export type SessionWorkspaceResult = { ok: true; path: string; workspaceId?: string } | { ok: false; error: string };

/** 会话配额检查：返回 null 表示可创建，否则返回给 429 的文案。 */
export function sessionQuotaError(deps: RouteDeps, tenantId: string): string | null {
  const tenant = deps.store.getTenant(tenantId);
  if (!tenant || tenant.maxSessions <= 0) return null;
  if (deps.store.countSessions(tenantId) < tenant.maxSessions) return null;
  return `租户 ${tenantId} 的会话配额已用尽（${tenant.maxSessions}）。请删除旧会话或由管理员调整 maxSessions。`;
}

export function resolveSessionWorkspace(workspaceId: unknown, deps: RouteDeps, tenantId: string): SessionWorkspaceResult {
  const base = deps.kernel.config.get<string>('sandboxRoot', deps.kernel.rootDir);
  const projects = deps.store.listWorkspaces();
  const requested = workspaceId === undefined ? undefined : projects.find((entry) => entry.id === workspaceId);
  let project = requested;
  if (workspaceId !== undefined) {
    if (!requested || !isSafeWorkspaceRoot(requested.path) || !existsSync(requested.path) || !statSync(requested.path).isDirectory()) {
      return { ok: false, error: '项目文件夹不存在或不可用' };
    }
  } else {
    // 默认 sandboxRoot 本身可能就是登记过的项目：把它的 id 一并写入，后续改路径也能跟随。
    project = projects.find((entry) => sameRoot(entry.path, base));
  }
  return {
    ok: true,
    path: tenantSandboxRoot(project?.path ?? base, tenantId),
    workspaceId: project?.id,
  };
}

function sameRoot(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.replace(/[\\/]+$/, '').toLowerCase() === right.replace(/[\\/]+$/, '').toLowerCase()
    : left.replace(/[\\/]+$/, '') === right.replace(/[\\/]+$/, '');
}
