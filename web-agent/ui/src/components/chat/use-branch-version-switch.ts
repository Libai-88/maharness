import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SessionBranchVersionGroup } from '../../generated/contracts';
import { sessionBranchApi } from '../../session-branch-api';
import type { BranchVersionSwitchApi } from './message-actions';

function isRealSessionKey(key: string | null | undefined): key is string {
  return Boolean(key && key.length >= 6 && !key.startsWith('draft'));
}

/** 拉取当前会话的同位版本组并提供跨分支切换（切换后由全局 session-forked 监听器加载目标会话消息）。 */
export function useBranchVersionSwitch(sessionKey: string | null | undefined): BranchVersionSwitchApi {
  const [groups, setGroups] = useState<SessionBranchVersionGroup[]>([]);

  useEffect(() => {
    if (!isRealSessionKey(sessionKey)) {
      setGroups([]);
      return;
    }
    let cancelled = false;
    sessionBranchApi
      .lineage(sessionKey)
      .then((res) => {
        if (!cancelled) setGroups(Array.isArray(res?.versions) ? res.versions : []);
      })
      .catch(() => {
        if (!cancelled) setGroups([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionKey]);

  const switchTo = useCallback(async (sessionId: string) => {
    const target = await sessionBranchApi.getSession(sessionId);
    window.dispatchEvent(new CustomEvent('maharness:session-forked', { detail: { session: target } }));
  }, []);

  const byMessageId = useMemo(() => new Map(groups.map((g) => [g.currentMessageId, g])), [groups]);
  return useMemo(() => ({ byMessageId, switchTo }), [byMessageId, switchTo]);
}
