import { sessionApi, workspacesApi } from '../api';
import { prepareInitialSession } from '../session-bootstrap';
import { writeViewLocation } from '../app-shell';
import { toast } from 'sonner';
import type { Session } from '../types';

interface Deps {
  projectId: string;
  settingsOpen: boolean;
  activeTab: string;
  loadCatalog: () => Promise<{ models: { provider: string; model: string }[] }>;
  setSessions: (rows: Session[]) => void;
  setSessionPage: (page: { nextCursor: string | null; hasMore: boolean }) => void;
  hydrateProjects: (workspaces: never, session: never) => void;
  switchSessionScope: (workspaceId: string) => unknown;
  setActiveId: (id: string) => void;
}

/** 首屏装载：会话首页、目录、工作区并行拉取，再落初始会话与路由。 */
export async function bootstrap(deps: Deps) {
  try {
    const [page, catalogData, workspaceRows] = await Promise.all([
      sessionApi.page(50, '', deps.projectId === 'all' ? undefined : deps.projectId),
      deps.loadCatalog(),
      workspacesApi.list().catch(() => []),
    ]);
    let rows = page.sessions;
    deps.setSessions(rows);
    deps.setSessionPage({ nextCursor: page.nextCursor ?? null, hasMore: page.hasMore });
    const wanted = new URLSearchParams(location.search).get('session');
    const initial = await prepareInitialSession(rows, catalogData.models[0], wanted);
    rows = initial.sessions;
    deps.setSessions(rows as never);
    deps.hydrateProjects(workspaceRows as never, initial.initialSession as never);
    if (initial.initialSession.workspaceId) void deps.switchSessionScope(initial.initialSession.workspaceId);
    deps.setActiveId(initial.initialId);
    writeViewLocation((deps.settingsOpen ? 'settings' : deps.activeTab) as never, initial.initialId, true);
  } catch (err) {
    console.error('[maharness] 初始加载失败:', err);
    toast.error(`初始加载失败：${err instanceof Error ? err.message : String(err)}`);
  }
}
