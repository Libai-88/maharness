/** 会话选择与搜索命中的统一入口；把跨会话跳转从 App 主文件移出。 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { sessionApi } from '../api';
import { writeViewLocation } from '../app-shell';
import type { MainTab } from '../components/sidebar-tabs';
import type { SessionSearchHit } from '../session-search-api';
import type { Session } from '../types';

interface Options {
  activeIdRef: { current: string | null };
  sessionsRef: { current: Session[] };
  ensureSession: (session: Session) => void;
  resetSessionView: () => void;
  setActiveId: (id: string | null) => void;
  setActiveTab: (tab: MainTab) => void;
  setSettingsOpen: (open: boolean) => void;
}

export function useSessionSelection({
  activeIdRef,
  sessionsRef,
  ensureSession,
  resetSessionView,
  setActiveId,
  setActiveTab,
  setSettingsOpen,
}: Options) {
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const selectSeqRef = useRef(0);
  const selectSession = useCallback(
    async (id: string, options?: { seed?: Session; focusMessageId?: string | null }) => {
      const seq = ++selectSeqRef.current;
      const focus = options?.focusMessageId ?? null;
      if (options?.seed) {
        ensureSession(options.seed);
        setFocusMessageId(focus);
        setActiveTab('chat');
        setSettingsOpen(false);
        writeViewLocation('chat', id);
        if (id === activeIdRef.current) return;
        resetSessionView();
        setActiveId(id);
        return;
      }
      if (id === activeIdRef.current) {
        setFocusMessageId(focus);
        setActiveTab('chat');
        setSettingsOpen(false);
        writeViewLocation('chat', id);
        return;
      }
      let target = sessionsRef.current.find((session) => session.id === id);
      if (!target) {
        try {
          target = await sessionApi.get(id);
        } catch (err) {
          if (seq === selectSeqRef.current) toast.error(`打开会话失败：${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      }
      if (seq !== selectSeqRef.current) return;
      ensureSession(target);
      setFocusMessageId(focus);
      setActiveTab('chat');
      setSettingsOpen(false);
      writeViewLocation('chat', id);
      resetSessionView();
      setActiveId(id);
    },
    [activeIdRef, ensureSession, resetSessionView, sessionsRef, setActiveId, setActiveTab, setSettingsOpen],
  );
  const openSearchHit = useCallback(
    (hit: SessionSearchHit) => void selectSession(hit.sessionId, { seed: hit.session, focusMessageId: hit.messageId ?? null }),
    [selectSession],
  );
  return { selectSession, openSearchHit, focusMessageId, setFocusMessageId };
}
