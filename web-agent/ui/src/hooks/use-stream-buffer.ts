import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import type { ChatMessage } from '../types';

interface Pending {
  id: string;
  content: string;
  reasoning: string;
}

/** SSE 增量按帧合流：每帧最多提交一次 setMessages，避免长会话下按 chunk 全树重渲染。 */
export function useStreamBuffer(setMessages: Dispatch<SetStateAction<ChatMessage[]>>) {
  const pendingRef = useRef<Pending | null>(null);
  const rafRef = useRef(0);

  const flush = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    setMessages((prev) =>
      prev.map((message) =>
        message.id === pending.id
          ? { ...message, content: message.content + pending.content, reasoning: (message.reasoning ?? '') + pending.reasoning }
          : message,
      ),
    );
  }, [setMessages]);

  const queue = useCallback(
    (id: string, patch: { content?: string; reasoning?: string }) => {
      const pending = pendingRef.current;
      if (pending && pending.id === id) {
        if (patch.content) pending.content += patch.content;
        if (patch.reasoning) pending.reasoning += patch.reasoning;
      } else {
        if (pending) flush(); // 换消息前冲刷旧缓冲
        pendingRef.current = { id, content: patch.content ?? '', reasoning: patch.reasoning ?? '' };
      }
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0;
          flush();
        });
      }
    },
    [flush],
  );

  return { pendingStreamRef: pendingRef, queueStreamText: queue, flushStreamBuffer: flush };
}
