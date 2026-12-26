/**
 * ui/src/hooks/use-session-actions.ts —— 会话级动作（新建/删除/归档/置顶/批量操作/重命名/切模式）。
 *
 * 从 App.tsx 抽出，避免主协调器继续膨胀；刷新回调进依赖数组，修掉空依赖导致的旧闭包。
 */
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';
import { sessionApi } from '../api';
import { writeViewLocation } from '../app-shell';
import type { MainTab } from '../components/sidebar-tabs';
import { sessionModePatch } from '../session-helpers';
import type { Session } from '../types';

interface Options {
  activeId: string | null;
  sel: { provider: string; model: string } | null;
  projectId: string;
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  refreshSessionPage: (preserveActive?: boolean) => Promise<unknown>;
  selectSession: (id: string, options?: { seed?: Session; focusMessageId?: string | null }) => Promise<void>;
  resetSessionView: () => void;
  setFocusMessageId: (id: string | null) => void;
  setActiveId: (id: string | null) => void;
  setActiveTab: (tab: MainTab) => void;
  setSettingsOpen: (open: boolean) => void;
}

function useSessionCreate({
  sel,
  projectId,
  setSessions,
  setFocusMessageId,
  resetSessionView,
  setActiveId,
  setActiveTab,
  setSettingsOpen,
}: Options) {
  return useCallback(async () => {
    try {
      const s = await sessionApi.create(sel?.model ?? '', sel?.provider ?? '', projectId === 'all' ? undefined : projectId);
      setSessions((prev) => [s, ...prev]);
      setFocusMessageId(null);
      resetSessionView();
      setActiveId(s.id);
      setActiveTab('chat');
      setSettingsOpen(false);
      writeViewLocation('chat', s.id);
      toast.success('已创建新会话');
    } catch (err) {
      toast.error(`新建会话失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [sel, resetSessionView, projectId, setSessions, setFocusMessageId, setActiveId, setActiveTab, setSettingsOpen]);
}

function useSessionDelete({ activeId, sessionsRef, setSessions, selectSession, resetSessionView, setActiveId }: Options) {
  return useCallback(
    async (id: string) => {
      try {
        await sessionApi.remove(id);
      } catch (err) {
        toast.error(`删除会话失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      toast.success('会话已删除');
      const next = sessionsRef.current.filter((s) => s.id !== id);
      setSessions(next);
      if (activeId === id) {
        if (next.length) void selectSession(next[0].id);
        else {
          setActiveId(null);
          resetSessionView();
        }
      }
    },
    [activeId, selectSession, resetSessionView, sessionsRef, setSessions, setActiveId],
  );
}

function useSessionOrderActions({ refreshSessionPage }: Options) {
  const archiveSession = useCallback(
    async (id: string, archived: boolean) => {
      try {
        await sessionApi.update(id, { archived });
        await refreshSessionPage();
        toast.success(archived ? '会话已归档' : '会话已取消归档');
      } catch (err) {
        toast.error(`归档操作失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshSessionPage],
  );

  const pinSession = useCallback(
    async (id: string, pinned: boolean) => {
      try {
        await sessionApi.update(id, { pinned });
        await refreshSessionPage();
        toast.success(pinned ? '会话已置顶' : '会话已取消置顶');
      } catch (err) {
        toast.error(`置顶操作失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshSessionPage],
  );

  /** 批量归档（未归档的标记归档） */
  const batchArchive = useCallback(
    async (ids: string[]) => {
      if (!ids.length) return;
      try {
        for (const id of ids) await sessionApi.update(id, { archived: true });
        await refreshSessionPage();
        toast.success(`已归档 ${ids.length} 个会话`);
      } catch (err) {
        toast.error(`批量归档失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshSessionPage],
  );

  const renameSession = useCallback(
    async (id: string, title: string) => {
      const t = title.trim();
      if (!t) return;
      try {
        await sessionApi.rename(id, t);
        await refreshSessionPage();
        toast.success('会话已重命名');
      } catch (err) {
        toast.error(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshSessionPage],
  );

  return { archiveSession, pinSession, batchArchive, renameSession };
}

function useSessionBatchDelete({ activeId, sessionsRef, refreshSessionPage, selectSession, resetSessionView, setActiveId }: Options) {
  /** 批量删除（后端事务原子批量接口） */
  return useCallback(
    async (ids: string[]) => {
      if (!ids.length) return;
      try {
        const r = await sessionApi.batchRemove(ids);
        const remaining = sessionsRef.current.filter((s) => !ids.includes(s.id));
        await refreshSessionPage(false);
        if (activeId && ids.includes(activeId)) {
          const next = remaining;
          if (next.length) void selectSession(next[0].id);
          else {
            setActiveId(null);
            resetSessionView();
          }
        }
        toast.success(`已删除 ${r.removed ?? ids.length} 个会话`);
      } catch (err) {
        toast.error(`批量删除失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [activeId, selectSession, resetSessionView, refreshSessionPage, sessionsRef, setActiveId],
  );
}

function useSessionMode({ activeId, setSessions }: Options) {
  return useCallback(
    async (mode: string) => {
      if (!activeId) return;
      try {
        await sessionApi.update(activeId, sessionModePatch(mode));
        setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, ...sessionModePatch(mode) } : s)));
        const label = mode === 'plan' ? '计划模式' : mode === 'goal' ? '目标模式' : '普通模式';
        toast.success(`已切换到${label}`);
      } catch (err) {
        toast.error(`切换模式失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [activeId, setSessions],
  );
}

/** 会话分叉后由 SessionBranchMenu 广播事件：先并入侧栏列表，再切换到新会话。 */
function useSessionForkListener({ setSessions, selectSession, setFocusMessageId }: Options) {
  useEffect(() => {
    const onForked = (event: Event) => {
      const session = (event as CustomEvent<{ session?: Session }>).detail?.session;
      if (!session?.id) return;
      setSessions((prev) => [session, ...prev.filter((item) => item.id !== session.id)]);
      setFocusMessageId(null);
      writeViewLocation('chat', session.id);
      void selectSession(session.id, { seed: session });
    };
    window.addEventListener('maharness:session-forked', onForked);
    return () => window.removeEventListener('maharness:session-forked', onForked);
  }, [setSessions, selectSession, setFocusMessageId]);
}

export function useSessionActions(options: Options) {
  useSessionForkListener(options);
  const createSession = useSessionCreate(options);
  const deleteSession = useSessionDelete(options);
  const { archiveSession, pinSession, batchArchive, renameSession } = useSessionOrderActions(options);
  const batchDelete = useSessionBatchDelete(options);
  const setSessionMode = useSessionMode(options);
  return { createSession, deleteSession, archiveSession, pinSession, batchDelete, batchArchive, renameSession, setSessionMode };
}
