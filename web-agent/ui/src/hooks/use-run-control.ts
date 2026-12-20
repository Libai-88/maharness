import { useCallback } from 'react';
import { activeRun, runsApi, streamChat, subscribeRun } from '../run-api';
import type { RunInfo } from '../run-api';
import { runProjection } from '../run-projection';
import { toast } from 'sonner';
import type { ChatHandlers } from '../api';
import type { StreamHandlerContext } from '../chat/stream-handlers';
import type { ChatMessage } from '../types';

interface Deps {
  currentRun: RunInfo | null;
  streaming: boolean;
  activeIdRef: { current: string | null };
  messagesRef: { current: ChatMessage[] };
  abortRef: { current: AbortController | null };
  currentRunRef: { current: RunInfo | null };
  sel: { provider: string; model: string } | null;
  makeStreamHandlers: (assistantId: string) => ChatHandlers;
  setMessages: StreamHandlerContext['setMessages'];
  setCurrentRun: StreamHandlerContext['setCurrentRun'];
  setStreaming: StreamHandlerContext['setStreaming'];
}

async function resumeTask(deps: Deps) {
  const { currentRun, streaming, activeIdRef, messagesRef, abortRef, makeStreamHandlers, setMessages, setCurrentRun, setStreaming } = deps;
  if (!currentRun || streaming || currentRun.status !== 'interrupted') return;
  const run = await runsApi.resume(currentRun.id);
  if (run.sessionId !== activeIdRef.current) return;
  let existing: ChatMessage | undefined;
  for (const message of messagesRef.current) {
    if (message.role === 'assistant' && message.runId === run.id) existing = message;
  }
  const assistantMsg: ChatMessage = {
    id: existing?.id ?? `run-${run.id}`,
    runId: run.id,
    role: 'assistant',
    content: '',
    streaming: true,
    tools: existing?.tools?.filter((tool) => tool.status !== 'running') ?? [],
    narration: existing?.narration ?? [],
    ts: existing?.ts ?? Date.now(),
    view: existing?.view,
  };
  setMessages((previous: ChatMessage[]) =>
    existing ? previous.map((message) => (message.id === existing?.id ? assistantMsg : message)) : [...previous, assistantMsg],
  );
  setCurrentRun(run);
  setStreaming(true);
  const ac = new AbortController();
  abortRef.current = ac;
  const surface = runProjection.openSession(run.sessionId);
  void subscribeRun(run.id, makeStreamHandlers(assistantMsg.id), ac.signal, run.eventCursor ?? 0, { store: runProjection, surface });
}

function stop(deps: Deps) {
  const run = deps.currentRunRef.current;
  if (run && activeRun(run))
    void runsApi
      .cancel(run.id)
      .then(deps.setCurrentRun)
      .catch((error) => toast.error(String(error)));
}

async function newTask(deps: Deps, message: string) {
  const { currentRunRef, abortRef, sel, makeStreamHandlers, setMessages, setStreaming } = deps;
  const run = currentRunRef.current;
  if (!run) return;
  await runsApi.cancel(run.id);
  let next = await runsApi.get(run.id);
  for (let attempt = 0; activeRun(next) && attempt < 60; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    next = await runsApi.get(run.id);
  }
  if (activeRun(next)) throw new Error('任务仍在停止，请等待后重试');
  abortRef.current?.abort();
  setStreaming(true);
  const assistantMsg: ChatMessage = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    content: '',
    streaming: true,
    tools: [],
    narration: [],
    ts: Date.now(),
  };
  setMessages((previous: ChatMessage[]) => [
    ...previous.map((m) => ({ ...m, streaming: false })),
    { id: `u-${Date.now()}`, role: 'user', content: message, ts: Date.now() },
    assistantMsg,
  ]);
  const ac = new AbortController();
  abortRef.current = ac;
  const surface = runProjection.openSession(run.sessionId);
  await streamChat(
    run.sessionId,
    { message, model: sel?.model, provider: sel?.provider, reworkOfRunId: activeRun(run) ? undefined : run.id },
    makeStreamHandlers(assistantMsg.id),
    ac.signal,
    { store: runProjection, surface },
  );
}

/* 运行控制：断点续跑、停止、换题重开。镜像 ref 由 App 注入。 */
export function useRunControl(deps: Deps) {
  return {
    resumeTask: useCallback(() => resumeTask(deps), [deps]),
    stop: useCallback(() => stop(deps), [deps]),
    newTask: useCallback((message: string) => newTask(deps, message), [deps]),
  };
}
