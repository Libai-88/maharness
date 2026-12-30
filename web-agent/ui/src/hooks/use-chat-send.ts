import { useCallback, useEffect, useRef } from 'react';
import type { MaterialRef } from '../material-api';
import type { PendingBranchDraft } from '../session-branch-events';
import { SESSION_BRANCH_READY_EVENT } from '../session-branch-events';
import { streamChat } from '../run-api';
import { runProjection } from '../run-projection';
import type { ChatHandlers } from '../api';
import { createStreamHandlers } from '../chat/stream-handlers';
import type { PendingStream, StreamHandlerContext } from '../chat/stream-handlers';
import { sendTarget } from '../session-helpers';
import { runSlashCommand } from '../app-commands';
import type { ChatMessage, Session } from '../types';
import type { ChatPrefs } from './use-chat-prefs';

type SetMessages = StreamHandlerContext['setMessages'];

interface ChatSendDeps {
  activeId: string | null;
  sel: { provider: string; model: string } | null;
  chatPrefs?: ChatPrefs;
  streaming: boolean;
  activeIdRef: { current: string | null };
  messagesRef: { current: ChatMessage[] };
  pendingStreamRef: { current: PendingStream | null };
  traceIdsRef: { current: Set<string> };
  queueStreamText: (id: string, patch: { content?: string; reasoning?: string }) => void;
  flushStreamBuffer: () => void;
  clearTraceSteps: () => void;
  setMessages: SetMessages;
  setSessions: StreamHandlerContext['setSessions'];
  setCurrentRun: StreamHandlerContext['setCurrentRun'];
  setSquad: StreamHandlerContext['setSquad'];
  setStreamStatus: StreamHandlerContext['setStreamStatus'];
  setBudgetHit: StreamHandlerContext['setBudgetHit'];
  setSessionCost: StreamHandlerContext['setSessionCost'];
  setStreaming: StreamHandlerContext['setStreaming'];
  setPendingInference: (pending: { objective: string; rationale: string; confidence: number } | null) => void;
  setSel: (next: { provider: string; model: string } | null) => void;
  onApprovalFromStream: StreamHandlerContext['onApprovalFromStream'];
  refreshSessionPage: () => Promise<unknown>;
  abortRef: { current: AbortController | null };
  sessionApi: { list: () => Promise<Session[]> };
  createSession: () => Promise<unknown>;
  resetSessionView: () => void;
}

/* 会话发送链路：事件处理器工厂、发送、验收条件确认。deps 由 App 装配。 */
export function useStreamHandlers(deps: ChatSendDeps) {
  const {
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
  } = deps;
  const refreshSessions = useCallback(() => {
    void deps.sessionApi
      .list()
      .then(setSessions)
      .catch(() => undefined);
  }, [setSessions, deps.sessionApi]);
  return useCallback(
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
}

async function refreshAfterSend(deps: ChatSendDeps) {
  try {
    await deps.refreshSessionPage();
  } catch {
    /* 会话列表刷新失败不影响本次回复 */
  }
}

async function runSlash(deps: ChatSendDeps, sid: string, text: string, sendText: (t: string) => Promise<void>): Promise<void> {
  await runSlashCommand(text.trim(), sid, {
    activeId: deps.activeId,
    setMessages: deps.setMessages,
    setSessions: deps.setSessions,
    setSel: deps.setSel,
    createSession: deps.createSession,
    resetSessionView: deps.resetSessionView,
    sendText,
  });
}

async function dispatchSend(
  deps: ChatSendDeps,
  handlers: (id: string) => ChatHandlers,
  text: string,
  frameworkChangeId?: string,
  materials?: MaterialRef[],
  requestKey?: string,
  images?: string[],
  branchSessionId?: string,
  allowWhileLoading = false,
): Promise<void> {
  const sid = branchSessionId ?? sendTarget(text, deps.activeId) ?? (images?.length && deps.activeId ? deps.activeId : null);
  deps.setPendingInference(null);
  if ((deps.streaming && !allowWhileLoading) || sid === null) return;
  if (text.trim().startsWith('/')) return runSlash(deps, sid, text, (r) => dispatchSend(deps, handlers, r));
  const key = requestKey ?? crypto.randomUUID();
  const attached = images?.length ? images : undefined;
  const userMsg: ChatMessage = {
    id: `u-${Date.now()}`,
    role: 'user',
    content: text,
    images: attached,
    ts: Date.now(),
    requestKey: key,
  };
  const assistantMsg: ChatMessage = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    content: '',
    streaming: true,
    tools: [],
    narration: [],
    ts: Date.now(),
    requestKey: key,
  };
  deps.setMessages((prev: ChatMessage[]) => [...prev, userMsg, assistantMsg]);
  deps.setStreaming(true);
  const ac = new AbortController();
  deps.abortRef.current = ac;
  const surface = runProjection.openSession(sid);
  await streamChat(
    sid,
    {
      message: text,
      images: attached,
      model: deps.sel?.model ?? '',
      provider: deps.sel?.provider ?? '',
      frameworkChangeId,
      materials,
      requestKey: key,
      reasoningEffort: deps.chatPrefs?.reasoningEffort,
      contextPreset: deps.chatPrefs?.contextPreset,
    },
    handlers(assistantMsg.id),
    ac.signal,
    { store: runProjection, surface },
  );
  await refreshAfterSend(deps);
}

export function useChatSend(deps: ChatSendDeps) {
  const makeStreamHandlers = useStreamHandlers(deps);
  const latestRef = useRef({ deps, makeStreamHandlers });
  latestRef.current = { deps, makeStreamHandlers };
  useEffect(() => {
    const onBranchDraftReady = (event: Event) => {
      const draft = (event as CustomEvent<PendingBranchDraft>).detail;
      if (!draft?.sessionId || draft.sessionId !== latestRef.current.deps.activeIdRef.current) return;
      const { deps: current, makeStreamHandlers: handlers } = latestRef.current;
      void dispatchSend(current, handlers, draft.text, undefined, undefined, undefined, draft.images, draft.sessionId, true);
    };
    window.addEventListener(SESSION_BRANCH_READY_EVENT, onBranchDraftReady);
    return () => window.removeEventListener(SESSION_BRANCH_READY_EVENT, onBranchDraftReady);
  }, []);
  const send = useCallback(
    (text: string, frameworkChangeId?: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) =>
      dispatchSend(deps, makeStreamHandlers, text, frameworkChangeId, materials, requestKey, images),
    [deps, makeStreamHandlers],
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
