/**
 * ui/src/hooks/use-session-pagination.ts —— 侧栏会话分页状态。
 *
 * 首屏只取一页；变更会话后刷新首屏而不是全量重拉；加载更多按 offset 追加并去重。
 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Session } from '../types';
import { fetchSessionPage } from '../session-page-api';

export function useSessionPagination(activeIdRef: { current: string | null }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionPage, setSessionPage] = useState({ nextOffset: 0, hasMore: false });
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const sessionPageRef = useRef(sessionPage);
  sessionPageRef.current = sessionPage;

  const refreshSessionPage = useCallback(
    async (preserveActive = true) => {
      const page = await fetchSessionPage(50, 0);
      setSessions((prev) => {
        const active = preserveActive ? prev.find((session) => session.id === activeIdRef.current) : undefined;
        return active && !page.sessions.some((session) => session.id === active.id) ? [active, ...page.sessions] : page.sessions;
      });
      setSessionPage({ nextOffset: page.nextOffset, hasMore: page.hasMore });
    },
    [activeIdRef],
  );

  const loadMoreSessions = useCallback(async () => {
    const current = sessionPageRef.current;
    if (loadingMoreSessions || !current.hasMore) return;
    setLoadingMoreSessions(true);
    try {
      const page = await fetchSessionPage(50, current.nextOffset);
      setSessions((prev) => {
        const seen = new Set(prev.map((session) => session.id));
        return [...prev, ...page.sessions.filter((session) => !seen.has(session.id))];
      });
      setSessionPage({ nextOffset: page.nextOffset, hasMore: page.hasMore });
    } catch (err) {
      toast.error(`加载更多会话失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingMoreSessions(false);
    }
  }, [loadingMoreSessions]);

  return {
    sessions,
    setSessions,
    sessionsRef,
    sessionPage,
    setSessionPage,
    loadingMoreSessions,
    refreshSessionPage,
    loadMoreSessions,
  };
}
