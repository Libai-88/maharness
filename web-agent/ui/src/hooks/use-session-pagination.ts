/**
 * ui/src/hooks/use-session-pagination.ts —— 侧栏会话分页状态。
 *
 * 首屏只取一页；变更会话后刷新首屏而不是全量重拉；加载更多按 cursor 追加并去重。
 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Session, SessionPage } from '../types';
import { fetchSessionPage } from '../session-page-api';

/** 保留当前会话：它若不在新页里，仍置顶，避免刷新后侧栏选中态丢失。 */
function withActiveSession(previous: Session[], page: SessionPage, activeId: string | null): Session[] {
  const active = previous.find((session) => session.id === activeId);
  return active && !page.sessions.some((session) => session.id === active.id) ? [active, ...page.sessions] : page.sessions;
}

/** 追加下一页并按 id 去重。 */
function appendUnique(previous: Session[], page: SessionPage): Session[] {
  const seen = new Set(previous.map((session) => session.id));
  return [...previous, ...page.sessions.filter((session) => !seen.has(session.id))];
}

export function useSessionPagination(activeIdRef: { current: string | null }, initialScope = 'all') {
  const [scope, setScope] = useState(initialScope);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionPage, setSessionPage] = useState<{ nextCursor: string | null; hasMore: boolean }>({ nextCursor: null, hasMore: false });
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  const scopeId = scope === 'all' ? undefined : scope;
  const requestSeq = useRef(0);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const sessionPageRef = useRef(sessionPage);
  sessionPageRef.current = sessionPage;
  /** 刷新某一页；返回实际写入的会话，供项目切换后立即定位最近会话。过期响应返回 null。 */
  const refreshSessionPage = useCallback(
    async (preserveActive = true, targetScope = scope): Promise<Session[] | null> => {
      const seq = ++requestSeq.current;
      const page = await fetchSessionPage(50, '', targetScope === 'all' ? undefined : targetScope);
      if (seq !== requestSeq.current) return null;
      const rows = preserveActive ? withActiveSession(sessionsRef.current, page, activeIdRef.current) : page.sessions;
      setSessions(rows);
      setSessionPage({ nextCursor: page.nextCursor ?? null, hasMore: page.hasMore });
      return rows;
    },
    [activeIdRef, scope],
  );
  /** 用户显式切换项目时才换查询范围；点会话自动同步项目筛选不调用它。 */
  const switchSessionScope = useCallback(
    (id: string) => {
      setScope(id);
      return refreshSessionPage(id === 'all', id);
    },
    [refreshSessionPage],
  );
  const loadMoreSessions = useCallback(async () => {
    const current = sessionPageRef.current;
    if (loadingMoreSessions || !current.hasMore || !current.nextCursor) return;
    const seq = requestSeq.current;
    setLoadingMoreSessions(true);
    try {
      const page = await fetchSessionPage(50, current.nextCursor, scopeId);
      if (seq !== requestSeq.current) return;
      setSessions((prev) => appendUnique(prev, page));
      setSessionPage({ nextCursor: page.nextCursor ?? null, hasMore: page.hasMore });
    } catch (err) {
      toast.error(`加载更多会话失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingMoreSessions(false);
    }
  }, [loadingMoreSessions, scopeId]);
  return {
    sessions,
    setSessions,
    sessionsRef,
    sessionPage,
    setSessionPage,
    loadingMoreSessions,
    refreshSessionPage,
    switchSessionScope,
    loadMoreSessions,
  };
}
