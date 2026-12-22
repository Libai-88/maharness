import { useEffect, useState } from 'react';
import { runsApi } from '../../run-api';
import type { Session } from '../../types';
import { attentionOfRuns, needsAttention, type RailAttention } from './rail-attention';

const POLL_MS = 8000;

function useAttentionMap(): Record<string, RailAttention> {
  const [attention, setAttention] = useState<Record<string, RailAttention>>({});
  useEffect(() => {
    let disposed = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      void runsApi
        .summaries()
        .then((runs) => {
          if (disposed) return;
          const next = attentionOfRuns(runs);
          setAttention((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  return attention;
}

/** 侧栏跨会话注意力：每 8 秒拉一次运行摘要，并给出「需要我处理」筛选结果。 */
export function useRailAttention(sessions: Session[]) {
  const attention = useAttentionMap();
  const [attentionOnly, setAttentionOnly] = useState(false);
  const attentionCount = sessions.filter((session) => needsAttention(attention[session.id]?.kind)).length;
  const onlyAttention = attentionOnly && attentionCount > 0;
  const visibleSessions = onlyAttention ? sessions.filter((session) => needsAttention(attention[session.id]?.kind)) : sessions;
  return {
    attention,
    visibleSessions,
    attentionCount,
    attentionOnly: onlyAttention,
    toggleAttention: () => setAttentionOnly((value) => !value),
  };
}
