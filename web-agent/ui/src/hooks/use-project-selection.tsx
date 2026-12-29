/**
 * ui/src/hooks/use-project-selection.tsx —— 项目选择、聚焦与 AppView 项目 props
 *
 * 从 App 拆出：选择项目后“跳到该项目最近会话，或清空到空白页”这段分支最占行数，
 * 连同项目名/技能工作区/会话过滤一起收在这里。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Session } from '../types';
import type { MainTab } from '../components/sidebar-tabs';
import type { WorkspaceInfo } from '../workspace-types';
import ProjectPicker from '../components/ProjectPicker';
import { workspaceLabel } from '../workspace-label';
import { writeViewLocation } from '../app-shell';

/** 会话归属项目：优先稳定 workspaceId；旧会话（无 id）退回路径比较。 */
function sessionInProject(session: Session, project: WorkspaceInfo): boolean {
  return session.workspaceId ? session.workspaceId === project.id : session.workspace === project.path;
}

function projectOfSession(session: Session | undefined, projects: WorkspaceInfo[]): WorkspaceInfo | undefined {
  if (!session) return undefined;
  if (session.workspaceId) {
    const byId = projects.find((project) => project.id === session.workspaceId);
    if (byId) return byId;
  }
  return projects.find((project) => project.path === session.workspace);
}

function clearSessionSelection(resetSessionView: () => void, setActiveId: (id: string | null) => void): void {
  resetSessionView();
  setActiveId(null);
}

function useSessionScopeSync({
  currentSession,
  projects,
  projectId,
  setProjectId,
  onProjectScopeChange,
}: {
  currentSession?: Session;
  projects: WorkspaceInfo[];
  projectId: string;
  setProjectId: (id: string) => void;
  onProjectScopeChange: (id: string, preserveActive?: boolean) => Promise<Session[] | null>;
}): void {
  const lastSessionId = useRef<string | null>(null);
  // 只在用户真正换会话时同步项目范围；用户显式切项目时不要被旧会话拉回去。
  useEffect(() => {
    const sessionId = currentSession?.id ?? null;
    if (!sessionId) {
      lastSessionId.current = null;
      return;
    }
    if (sessionId === lastSessionId.current) return;
    lastSessionId.current = sessionId;
    const match = projectOfSession(currentSession, projects);
    if (match && match.id !== projectId) {
      setProjectId(match.id);
      void onProjectScopeChange(match.id, true).catch(() => undefined);
    }
  }, [currentSession, projects, projectId, setProjectId, onProjectScopeChange]);
}

/** 切到项目页后：优先打开该项目最新会话；没有会话就回到空白会话页。 */
function focusScopedProject(
  id: string,
  scoped: Session[],
  projects: WorkspaceInfo[],
  selectSession: (id: string) => Promise<void>,
  resetSessionView: () => void,
  setActiveId: (id: string | null) => void,
  onTab: (tab: MainTab) => void,
): void {
  if (id === 'all') return;
  const project = projects.find((entry) => entry.id === id);
  if (!project) {
    clearSessionSelection(resetSessionView, setActiveId);
    return;
  }
  const latest = scoped.find((session) => sessionInProject(session, project) && !session.archived);
  if (latest) {
    void selectSession(latest.id);
    return;
  }
  clearSessionSelection(resetSessionView, setActiveId);
  onTab('chat');
  writeViewLocation('chat');
}

function useProjectActions({
  projects,
  setProjectId,
  mergeProject,
  sessions,
  selectSession,
  resetSessionView,
  setActiveId,
  onTab,
  onProjectScopeChange,
}: {
  projects: WorkspaceInfo[];
  setProjectId: (id: string) => void;
  mergeProject: (project: WorkspaceInfo) => void;
  sessions: Session[];
  selectSession: (id: string) => Promise<void>;
  resetSessionView: () => void;
  setActiveId: (id: string | null) => void;
  onTab: (tab: MainTab) => void;
  onProjectScopeChange: (id: string, preserveActive?: boolean) => Promise<Session[] | null>;
}) {
  const focusProject = useCallback(
    (project: WorkspaceInfo | undefined) => {
      const latest = project ? sessions.find((session) => sessionInProject(session, project) && !session.archived) : undefined;
      if (latest && project) {
        setProjectId(project.id);
        void selectSession(latest.id);
        return;
      }
      setProjectId(project?.id ?? 'all');
      clearSessionSelection(resetSessionView, setActiveId);
      onTab('chat');
      writeViewLocation('chat');
    },
    [onTab, resetSessionView, selectSession, sessions, setActiveId, setProjectId],
  );
  const selectProject = useCallback(
    (id: string) => {
      setProjectId(id);
      void onProjectScopeChange(id)
        .then((scoped) => {
          if (scoped) focusScopedProject(id, scoped, projects, selectSession, resetSessionView, setActiveId, onTab);
        })
        .catch(() => clearSessionSelection(resetSessionView, setActiveId));
    },
    [onProjectScopeChange, onTab, projects, resetSessionView, selectSession, setActiveId, setProjectId],
  );
  const addProject = useCallback(
    (project: WorkspaceInfo) => {
      mergeProject(project);
      focusProject(project);
      void onProjectScopeChange(project.id).catch(() => undefined);
    },
    [focusProject, mergeProject, onProjectScopeChange],
  );
  return { selectProject, addProject };
}

export function useProjectSelection({
  projects,
  projectId,
  setProjectId,
  mergeProject,
  sessions,
  currentSession,
  selectSession,
  resetSessionView,
  setActiveId,
  onTab,
  onProjectScopeChange,
}: {
  projects: WorkspaceInfo[];
  projectId: string;
  setProjectId: (id: string) => void;
  mergeProject: (project: WorkspaceInfo) => void;
  sessions: Session[];
  currentSession?: Session;
  selectSession: (id: string) => Promise<void>;
  resetSessionView: () => void;
  setActiveId: (id: string | null) => void;
  onTab: (tab: MainTab) => void;
  onProjectScopeChange: (id: string, preserveActive?: boolean) => Promise<Session[] | null>;
}) {
  const selectedProject = projects.find((project) => project.id === projectId);
  const sessionProject = projectOfSession(currentSession, projects);
  useSessionScopeSync({ currentSession, projects, projectId, setProjectId, onProjectScopeChange });
  const { selectProject, addProject } = useProjectActions({
    projects,
    setProjectId,
    mergeProject,
    sessions,
    selectSession,
    resetSessionView,
    setActiveId,
    onTab,
    onProjectScopeChange,
  });

  const projectViewProps = useProjectViewProps({
    selectedProject,
    sessionProject,
    sessions,
    projectId,
    projects,
    selectProject,
    addProject,
  });
  return { selectProject, addProject, projectViewProps };
}

function useProjectViewProps({
  selectedProject,
  sessionProject,
  sessions,
  projectId,
  projects,
  selectProject,
  addProject,
}: {
  selectedProject?: WorkspaceInfo;
  sessionProject?: WorkspaceInfo;
  sessions: Session[];
  projectId: string;
  projects: WorkspaceInfo[];
  selectProject: (id: string) => void;
  addProject: (project: WorkspaceInfo) => void;
}) {
  const filteredSessions = useMemo(
    () => (selectedProject ? sessions.filter((session) => sessionInProject(session, selectedProject)) : sessions),
    [selectedProject, sessions],
  );
  const projectPicker = useMemo(
    () => <ProjectPicker projects={projects} selected={projectId} onSelect={selectProject} onAdd={addProject} />,
    [addProject, projectId, projects, selectProject],
  );
  return useMemo(
    () => ({
      sessions: filteredSessions,
      projectId,
      projects,
      projectName: sessionProject ? workspaceLabel(sessionProject) : selectedProject ? workspaceLabel(selectedProject) : undefined,
      skillsWorkspaceId: selectedProject?.id ?? sessionProject?.id,
      skillsWorkspaceName: selectedProject ? workspaceLabel(selectedProject) : sessionProject ? workspaceLabel(sessionProject) : undefined,
      projectPicker,
      onSelectProject: selectProject,
    }),
    [filteredSessions, projectId, projectPicker, projects, selectProject, selectedProject, sessionProject],
  );
}
