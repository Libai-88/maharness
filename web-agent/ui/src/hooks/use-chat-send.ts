import { useCallback } from 'react';
import type { MaterialRef } from '../material-api';
import { streamChat } from '../run-api';
import { createStreamHandlers } from '../chat/stream-handlers';
import { sendTarget } from '../session-helpers';
import { runSlashCommand } from '../app-commands';
import type { ChatMessage } from '../types';

/* 会话发送链路：事件处理器工厂、发送、验收条件确认。deps 由 App 装配。 */
export function useChatSend(deps: any) {
  const {
    activeId,
    sel,
    streaming,
    activeIdRef,
    messagesRef,
    pendingStreamRef,
    traceIdsRef,
    queueStreamText,
    flushStreamBuffer,
    clearTraceSteps,
    setMessages,
    setSessions,
    setCurrentRun,
    setSquad,
    setStreamStatus,
    setBudgetHit,
    setSessionCost,
    setStreaming,
    onApprovalFromStream,
    refreshSessionPage,
  } = deps;

  const refreshSessions = useCallback(() => {
    void deps.sessionApi
      .list()
      .then(setSessions)
      .catch(() => undefined);
  }, [setSessions, deps.sessionApi]);

  const makeStreamHandlers = useCallback(
    (assistantId: string) =>
      createStreamHandlers(
        {
          activeId,
          activeIdRef,
          messagesRef,
          pendingStreamRef,
          traceIdsRef,
          queueStreamText,
          flushStreamBuffer,
          clearTraceSteps,
          setMessages,
          setSessions,
          setCurrentRun,
          setSquad,
          setStreamStatus,
          setBudgetHit,
          setSessionCost,
          setStreaming,
          onApprovalFromStream,
          refreshSessions,
        },
        assistantId,
      ),
    [activeId, queueStreamText, flushStreamBuffer, clearTraceSteps, onApprovalFromStream, refreshSessions],
  );

  const send = useCallback(
    async (text: string, frameworkChangeId?: string, materials?: MaterialRef[]) => {
      const sid = sendTarget(text, activeId);
      deps.setPendingInference(null);
      if (streaming || sid === null) return;
      if (text.trim().startsWith('/')) {
        await runSlashCommand(text.trim(), sid, {
          activeId,
          setMessages,
          setSessions: deps.setSessions as never,
          setSel: deps.setSel,
          createSession: deps.createSession,
          resetSessionView: deps.resetSessionView,
        });
        return;
      }
      const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', content: text, ts: Date.now() };
      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: '',
        streaming: true,
        tools: [],
        narration: [],
        ts: Date.now(),
      };
      setMessages((prev: ChatMessage[]) => [...prev, userMsg, assistantMsg]);
      setStreaming(true);
      const ac = new AbortController();
      deps.abortRef.current = ac;
      await streamChat(
        sid,
        { message: text, model: sel?.model ?? '', provider: sel?.provider ?? '', frameworkChangeId, materials },
        makeStreamHandlers(assistantMsg.id),
        ac.signal,
      );
      try {
        await refreshSessionPage();
      } catch {
        /* 会话列表刷新失败不影响本次回复 */
      }
    },
    [activeId, sel, streaming, makeStreamHandlers, refreshSessionPage],
  );

  const confirmInference = useCallback(
    (objective: string, acceptance: string) => {
      const condition = acceptance.trim();
      if (!condition) return;
      void send(`${objective}\n验收条件：${condition}`);
    },
    [send],
  );

  return { makeStreamHandlers, send, confirmInference };
}
