/** 长会话消息分页：首屏取一页，搜索命中落在首屏外时才回退全量。 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { sessionApi } from '../api';
import { replayMessages } from '../replay';
import type { ChatMessage, MessagePage } from '../types';

interface Options {
  activeId: string | null;
  activeIdRef: { current: string | null };
  streaming: boolean;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setSessionCost: React.Dispatch<React.SetStateAction<number>>;
}

export function useMessagePage({ activeId, activeIdRef, streaming, setMessages, setSessionCost }: Options) {
  const [page, setPage] = useState<{ hasMore: boolean; cursor: string | null }>({ hasMore: false, cursor: null });
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingTargetRef = useRef<string | null>(null);
  const epochRef = useRef(0);

  const reset = useCallback(() => {
    epochRef.current += 1;
    loadingTargetRef.current = null;
    setPage({ hasMore: false, cursor: null });
    setLoadingEarlier(false);
  }, []);

  const apply = useCallback(
    (next: MessagePage) => {
      setPage({ hasMore: next.hasMore, cursor: next.nextCursor });
      setSessionCost(next.totalCost);
    },
    [setSessionCost],
  );

  const loadInitial = useCallback(async (id: string, focusMessageId: string | null): Promise<MessagePage> => {
    const latest = await sessionApi.messagePage(id, { limit: 200 });
    if (!focusMessageId || latest.messages.some((message) => message.id === focusMessageId)) return latest;
    const all = await sessionApi.messages(id);
    return {
      messages: all,
      hasMore: false,
      nextCursor: null,
      totalCost: all.reduce((total, message) => total + (message.cost ?? 0), 0),
    };
  }, []);

  const loadEarlier = useCallback(async () => {
    const target = activeId;
    if (!target || !page.cursor || loadingTargetRef.current === target || streaming) return;
    loadingTargetRef.current = target;
    const epoch = epochRef.current;
    setLoadingEarlier(true);
    try {
      const older = await sessionApi.messagePage(target, { limit: 200, before: page.cursor });
      if (epochRef.current !== epoch || activeIdRef.current !== target) return;
      setMessages((previous) => [...replayMessages(older.messages), ...previous]);
      apply(older);
    } catch (error) {
      if (activeIdRef.current === target) toast.error(`加载更早消息失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (loadingTargetRef.current === target) {
        loadingTargetRef.current = null;
        if (activeIdRef.current === target) setLoadingEarlier(false);
      }
    }
  }, [activeId, activeIdRef, apply, page.cursor, setMessages, streaming]);

  return { page, loadingEarlier, reset, apply, loadInitial, loadEarlier };
}
