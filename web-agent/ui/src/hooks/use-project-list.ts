/**
 * ui/src/hooks/use-project-list.ts —— 项目列表与当前项目 id 的基础状态
 *
 * 从 App 拆出：加载、合并、初始定位都属于“项目列表”这一件事，
 * 不掺会话选择逻辑，避免和 selectSession 互相依赖。
 */
import { useCallback, useState } from 'react';
import type { Session } from '../types';
import type { WorkspaceInfo } from '../workspace-types';

export function useProjectList() {
  const [projects, setProjects] = useState<WorkspaceInfo[]>([]);
  const [projectId, setProjectId] = useState('all');

  const hydrateProjects = useCallback((rows: WorkspaceInfo[], initialSession?: Session) => {
    const list = Array.isArray(rows) ? rows : [];
    setProjects(list);
    const byId = initialSession?.workspaceId ? list.find((project) => project.id === initialSession.workspaceId) : undefined;
    setProjectId(byId?.id ?? list.find((project) => project.path === initialSession?.workspace)?.id ?? 'all');
  }, []);

  const mergeProject = useCallback((project: WorkspaceInfo) => {
    setProjects((previous) => [...previous.filter((entry) => entry.id !== project.id), project]);
  }, []);

  return { projects, projectId, setProjectId, hydrateProjects, mergeProject };
}
