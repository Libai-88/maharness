/**
 * server/routes/shared.ts —— 路由层共享工具的汇总出口
 *
 * 原先 506 行的口袋文件按关注点拆开（ADR 0010），工具本体落在 `server/http/`：
 *   - `http/scope.ts`        租户与注册依赖
 *   - `http/sse.ts`          事件帧与连接配额
 *   - `http/security.ts`     密钥掩码、SSRF 边界、逐跳校验抓取
 *   - `http/exec.ts`         沙箱 git 与文件管理器
 *   - `http/chat-service.ts` 对话能力层端口解析与热刷新
 *
 * 放在 `http/` 而不是 `routes/`，是为了让 `usecases/` 也能用这些无状态的协议工具，
 * 而不必反向 import 路由层（依赖方向：routes → usecases → services/store）。
 */
export * from '../http/scope';
export * from '../http/sse';
export * from '../http/security';
export * from '../http/exec';
export * from '../http/chat-service';

import type { Request } from 'express';
import { tenantSandboxRoot } from '../tenant-workspace';
import { tenantIdOf, type RouteDeps } from '../http/scope';
import { assessWorkspaceRoot, workspaceRealPath } from './workspaces';

/** 所有经 query 进入文件/git/materials 的工作区都必须过同一套根判定。
 *  修复前入库的危险会话（如 session.workspace=C:\）不能借 ?session= 绕过 /switch 的复检。
 *  junction/symlink 先落真实路径再判定，返回真实根给沙箱使用。 */
function assertWorkspaceRoot(path: string): string {
  const real = workspaceRealPath(path);
  const verdict = assessWorkspaceRoot(real);
  if (!verdict.ok) throw new Error(verdict.message);
  return real;
}

export function requestWorkspace(req: Request, { kernel, store }: RouteDeps): string {
  const tenant = tenantIdOf(req);
  const fallback = tenantSandboxRoot(kernel.config.get<string>('sandboxRoot', kernel.rootDir), tenant);
  if (typeof req.query.session === 'string') {
    const session = store.getSession(req.query.session, tenant);
    if (!session) throw new Error('会话不存在');
    // 优先用稳定身份解析：项目目录被移动/改名后，旧 workspace 路径会失效，workspaceId 仍指向同一项目。
    if (session.workspaceId) {
      const project = store.listWorkspaces().find((entry) => entry.id === session.workspaceId);
      if (project) return tenantSandboxRoot(assertWorkspaceRoot(project.path), tenant);
    }
    return assertWorkspaceRoot(session.workspace ?? fallback);
  }
  if (typeof req.query.workspaceId === 'string') {
    const project = store.listWorkspaces().find((entry) => entry.id === req.query.workspaceId);
    if (!project) throw new Error('项目不存在');
    assertWorkspaceRoot(project.path);
    return tenantSandboxRoot(project.path, tenant);
  }
  return assertWorkspaceRoot(fallback);
}
