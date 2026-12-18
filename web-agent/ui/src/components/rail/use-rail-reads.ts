/**
 * use-rail-reads.ts —— 目录脊的已读标记
 *
 * 只做一件事：把「最近打开过的会话」写进 `maharness-reads`，供未读方块判断。
 * 从 Sidebar 抽出，主组件只拿 `reads` 去渲染，不再自己管 localStorage。
 */
import { useCallback, useEffect, useState } from 'react';

const READS_KEY = 'maharness-reads';

function loadReads(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(READS_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

export function useRailReads(activeId: string | null) {
  const [reads, setReads] = useState<Record<string, number>>(loadReads);

  const markRead = useCallback((id: string | null) => {
    if (!id) return;
    setReads((previous) => {
      const next = { ...previous, [id]: Date.now() };
      try {
        localStorage.setItem(READS_KEY, JSON.stringify(next));
      } catch {
        // localStorage may be unavailable in privacy mode.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    markRead(activeId);
  }, [activeId, markRead]);

  return { reads, markRead };
}
